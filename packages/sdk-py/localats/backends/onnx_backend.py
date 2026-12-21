from pathlib import Path

from ..types import ReaderOutput
from .pack import read_manifest, read_pack, read_verified_bytes, model_info
from ..router import LOCALATS_V1_EXECUTION_PROFILE


class OnnxBackend:
    def __init__(self, path, *, manifest=None, tokenizer=None, providers=("CPUExecutionProvider",),
                 max_tokens=None, window_max_tokens=None, window_overlap_tokens=None,
                 maxTokens=None, windowMaxTokens=None, windowOverlapTokens=None, tokenizer_bytes=None):
        self.path = Path(path)
        self.manifest_source = manifest
        self.tokenizer_path = Path(tokenizer) if tokenizer is not None else None
        self._tokenizer_bytes = tokenizer_bytes
        self.providers = tuple(providers)
        self.session = None
        self._max_tokens_option = max_tokens if max_tokens is not None else maxTokens
        self._window_max_tokens_option = window_max_tokens if window_max_tokens is not None else windowMaxTokens
        self._window_overlap_tokens_option = (window_overlap_tokens if window_overlap_tokens is not None
                                              else windowOverlapTokens)
        self.window_max_tokens = self._window_max_tokens_option
        self.window_overlap_tokens = self._window_overlap_tokens_option
        for name, value, low, high in (
            ("max_tokens", self._max_tokens_option, 8, 7999),
            ("window_max_tokens", self._window_max_tokens_option, 8, 7999),
            ("window_overlap_tokens", self._window_overlap_tokens_option, 0, 7999),
        ):
            if value is not None and (type(value) is not int or not low <= value <= high):
                raise ValueError(f"{name} must be an integer between {low} and {high}")

    def load(self):
        if self.session is not None:
            return
        directory = self.path if self.path.is_dir() else self.path.parent
        manifest = read_manifest(directory, self.manifest_source)
        self.manifest, self.tokenizer = read_pack(
            directory, manifest, self.tokenizer_path or directory / "tokenizer.json", tokenizer_bytes=self._tokenizer_bytes)
        if not self.manifest["filename"].endswith(".onnx"):
            raise ValueError("Expected an ONNX model manifest")
        model_path = directory / manifest["filename"] if self.path == directory else self.path
        raw = read_verified_bytes(model_path, self.manifest)
        import onnxruntime as ort

        profile = LOCALATS_V1_EXECUTION_PROFILE
        self.max_tokens = min(self.manifest["maxTokens"], self._max_tokens_option or profile["maxTokens"])
        self.window_max_tokens = self._window_max_tokens_option or profile["windowMaxTokens"]
        self.window_overlap_tokens = (self._window_overlap_tokens_option if self._window_overlap_tokens_option is not None
                                      else profile["windowOverlapTokens"])
        self.calibration = self.manifest["calibration"]
        self.session = ort.InferenceSession(raw, providers=list(self.providers))

    def score(self, request):
        if self.session is None:
            raise RuntimeError("Load the LocalATS reader first")
        ids, start = request.input_ids, request.resume_start
        bio, support, evidence = self.session.run(
            ["req_bio_logits", "support_logits", "evidence_logits"],
            {"input_ids": [ids], "attention_mask": [[1] * len(ids)],
             "resume_mask": [[float(start <= i < len(ids) - 1) for i in range(len(ids))]],
             "req_membership": request.membership},
        )
        return ReaderOutput(bio[0].tolist(), support.tolist(), evidence.tolist())

    def get_info(self):
        if self.session is None:
            raise RuntimeError("Load the LocalATS reader first")
        return model_info(self.manifest, "onnx", self.session.get_providers()[0])

    def dispose(self):
        self.session = None
