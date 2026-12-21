"""Offline 1B reader with the training checkpoint's three heads."""
from __future__ import annotations

import math
from pathlib import Path

from ..types import ReaderOutput
from .pack import read_pack, verify_file, model_info


def build_reader_class():
    """Lazily define PyTorch module so non-ML local tests can inspect package safely."""
    import torch
    from torch import nn

    class TechATSReader(nn.Module):
        """Single-pass joint reader for JD + Resume up to 8,192 tokens.

        Inputs:
            input_ids: [1, N] int64
            attention_mask: [1, N] int64 (1 = valid token, 0 = pad)
            resume_mask: [1, N] float32 (1.0 = resume token, 0.0 = JD/special/pad)
            req_membership: [R, N] float32 (row-normalized token weights per JD requirement)

        Outputs:
            token_states: [1, N, D] float32
            req_bio_logits: [1, N, 5] float32 (O, B-REQ, I-REQ, B-PREF, I-PREF)
            evidence_logits: [R, N] float32 (masked to -1e4 outside resume_mask)
            support_logits: [R, 4] float32 (supported, partial, not_evidenced, contradicted)
        """

        def __init__(self, encoder: nn.Module):
            super().__init__()
            self.encoder = encoder
            width = int(encoder.config.hidden_size)
            self.width = width
            self.scale = 1.0 / math.sqrt(width)

            # Head 1: Fused JD requirement BIO + necessity tagger
            self.req_bio = nn.Linear(width, 5)

            # Head 2: Bilinear requirement -> resume evidence attention
            self.evidence_query = nn.Linear(width, width, bias=False)
            self.evidence_key = nn.Linear(width, width, bias=False)

            # Head 3: 4-way requirement support classifier over [req, ev, req-ev, req*ev]
            self.support = nn.Sequential(
                nn.Linear(width * 4, 256),
                nn.GELU(),
                nn.Linear(256, 4),
            )

        def forward(
            self,
            input_ids: torch.Tensor,
            attention_mask: torch.Tensor,
            resume_mask: torch.Tensor,
            req_membership: torch.Tensor,
        ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
            out = self.encoder(input_ids=input_ids, attention_mask=attention_mask)
            states = out.last_hidden_state  # [1, N, D]
            hidden = states[0]  # [N, D]

            req_bio_logits = self.req_bio(states)  # [1, N, 5]

            # Pool each JD requirement span using normalized membership matrix [R, N]
            req_vecs = torch.matmul(req_membership, hidden)  # [R, D]

            # Bilinear attention strictly over resume tokens
            q = self.evidence_query(req_vecs)  # [R, D]
            k = self.evidence_key(hidden)  # [N, D]
            raw_ev = torch.matmul(q, k.transpose(0, 1)) * self.scale  # [R, N]

            # Mask non-resume tokens with -1e4 (FP16-safe!)
            mask_bias = (1.0 - resume_mask) * (-10000.0)  # [1, N]
            evidence_logits = raw_ev + mask_bias  # [R, N]

            ev_weights = torch.softmax(evidence_logits, dim=-1)  # [R, N]
            ev_vecs = torch.matmul(ev_weights, hidden)  # [R, D]

            pair_feats = torch.cat(
                (req_vecs, ev_vecs, req_vecs - ev_vecs, req_vecs * ev_vecs),
                dim=-1,
            )  # [R, 4D]
            support_logits = self.support(pair_feats)  # [R, 4]

            return states, req_bio_logits, evidence_logits, support_logits

    return TechATSReader


def _validate_optional_limit(name, value, minimum, maximum):
    if value is None:
        return None
    if type(value) is not int or not minimum <= value <= maximum:
        raise ValueError(f"{name} must be an integer between {minimum} and {maximum}")
    return value


class Torch1BBackend:
    def __init__(self, directory, *, manifest=None, device="auto", max_tokens=None, window_max_tokens=None,
                 window_overlap_tokens=None, maxTokens=None, windowMaxTokens=None, windowOverlapTokens=None):
        self.directory = Path(directory).resolve()
        self.manifest_source = manifest
        self.device = device
        self.reader = None
        self._max_tokens_option = _validate_optional_limit(
            "max_tokens", max_tokens if max_tokens is not None else maxTokens, 8, 7999)
        self._window_max_tokens_option = _validate_optional_limit(
            "window_max_tokens", window_max_tokens if window_max_tokens is not None else windowMaxTokens, 8, 7999)
        overlap = window_overlap_tokens if window_overlap_tokens is not None else windowOverlapTokens
        self._window_overlap_tokens_option = _validate_optional_limit("window_overlap_tokens", overlap, 0, 7999)
        self.window_max_tokens = self._window_max_tokens_option or (4096 if str(device).startswith("cuda") else 2560)
        self.window_overlap_tokens = 256 if self._window_overlap_tokens_option is None else self._window_overlap_tokens_option
        self.max_tokens = self._max_tokens_option if self._max_tokens_option is not None else 7999

    def load(self):
        if self.reader is not None:
            return
        self.manifest, self.tokenizer = read_pack(self.directory, self.manifest_source, self.directory / "tokenizer.json")
        if self.manifest["id"] != "localats-v1-1b-tech-en" or not self.manifest["filename"].endswith(".safetensors"):
            raise ValueError("Expected a LocalATS v1 1B safetensors model manifest")
        weights_path = self.directory / self.manifest["filename"]
        verify_file(weights_path, self.manifest)
        import torch
        from safetensors.torch import load_file
        from transformers import AutoConfig, AutoModel

        device = self.device
        if device == "auto":
            device = ("cuda" if torch.cuda.is_available() else "mps" if torch.backends.mps.is_available() else "cpu")
        if device not in ("cpu", "cuda", "mps") and not device.startswith("cuda:"):
            raise ValueError("Device must be auto, cpu, cuda, cuda:N, or mps")
        self.runtime = device
        self.torch = torch
        # Full reader weights include the encoder. Config construction is local
        # and strict state loading verifies every backbone and head parameter.
        config = AutoConfig.from_pretrained(str(self.directory), local_files_only=True, trust_remote_code=False)
        if getattr(config, "max_position_embeddings", 0) < self.manifest["maxTokens"]:
            raise ValueError("Encoder context is smaller than the manifest context")
        with torch.device("meta"):
            encoder = AutoModel.from_config(config, trust_remote_code=False, attn_implementation="sdpa")
            reader = build_reader_class()(encoder)
        state = load_file(str(weights_path), device=device)
        # ModernBERT has nonpersistent RoPE buffers. Building on CPU initializes
        # those buffers while assign=True reuses the verified checkpoint tensors.
        if any(buffer.is_meta for buffer in reader.buffers()):
            encoder = AutoModel.from_config(config, trust_remote_code=False, attn_implementation="sdpa")
            reader = build_reader_class()(encoder)
        reader.load_state_dict(state, strict=True, assign=True)
        del state
        self.max_tokens = (self._max_tokens_option if self._max_tokens_option is not None
                           else int(self.manifest["maxTokens"]))
        if self._window_max_tokens_option is not None:
            window_max = self._window_max_tokens_option
        elif self.manifest.get("windowMaxTokens") is not None:
            window_max = int(self.manifest["windowMaxTokens"])
        else:
            window_max = 4096 if str(device).startswith("cuda") else 2560
        self.window_max_tokens = int(window_max)
        if self._window_overlap_tokens_option is not None:
            overlap = self._window_overlap_tokens_option
        elif self.manifest.get("windowOverlapTokens") is not None:
            overlap = int(self.manifest["windowOverlapTokens"])
        else:
            overlap = 256
        self.window_overlap_tokens = int(overlap)
        self.calibration = self.manifest["calibration"]
        use_bf16 = device == "cpu" or device == "mps" or torch.cuda.is_bf16_supported(including_emulation=False)
        self.dtype = torch.bfloat16 if use_bf16 else torch.float32
        try:
            self.reader = reader.eval().to(device=device, dtype=self.dtype)
        except (RuntimeError, TypeError):
            if device != "mps" or self.dtype != torch.bfloat16:
                raise
            self.dtype = torch.float32
            self.reader = reader.eval().to(device=device, dtype=self.dtype)

    def score(self, request):
        if self.reader is None:
            raise RuntimeError("Load the LocalATS reader first")
        torch = self.torch
        ids, start = request.input_ids, request.resume_start
        with torch.inference_mode():
            _, bio, evidence, support = self.reader(
                input_ids=torch.tensor([ids], dtype=torch.long, device=self.runtime),
                attention_mask=torch.ones((1, len(ids)), dtype=torch.long, device=self.runtime),
                resume_mask=torch.tensor([[start <= i < len(ids) - 1 for i in range(len(ids))]],
                                         dtype=self.dtype, device=self.runtime),
                req_membership=torch.tensor(request.membership, dtype=self.dtype, device=self.runtime),
            )
        return ReaderOutput(bio[0].float().tolist(), support.float().tolist(), evidence.float().tolist())

    def get_info(self):
        if self.reader is None:
            raise RuntimeError("Load the LocalATS reader first")
        return model_info(self.manifest, "torch", f"{self.runtime}-{str(self.dtype).split('.')[-1]}")

    def dispose(self):
        self.reader = None
