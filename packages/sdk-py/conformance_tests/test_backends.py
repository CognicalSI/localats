import hashlib
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from localats import LocalATS
from localats.backends.onnx_backend import OnnxBackend
from localats.types import ReaderInput


class ModelBackends(unittest.TestCase):
    def test_onnx_directory_resolves_the_manifest_filename_and_qualified_profile(self):
        with tempfile.TemporaryDirectory() as directory:
            self.write_pack(directory)
            session = SimpleNamespace(get_providers=lambda: ["CPUExecutionProvider"])
            with patch.dict(sys.modules, {"onnxruntime": SimpleNamespace(InferenceSession=lambda *a, **kw: session)}):
                for reader in (LocalATS.from_local(directory, backend="onnx"), LocalATS.from_onnx(directory)):
                    with reader:
                        backend = reader._backend
                        self.assertEqual(backend.get_info()["id"], "localats-v1-fixture")
                        self.assertEqual((backend.max_tokens, backend.window_max_tokens, backend.window_overlap_tokens),
                                         (4096, 4096, 256))

    def test_hash_verified_before_optional_runtime_import(self):
        with tempfile.TemporaryDirectory() as directory:
            path = self.write_pack(directory)
            path.write_bytes(b"bad")
            with patch.dict(sys.modules, {"onnxruntime": None}):
                with self.assertRaisesRegex(ValueError, "SHA-256"):
                    LocalATS.from_onnx(path)

    def test_onnx_uses_reader_input_masks(self):
        class Tensor(list):
            def tolist(self):
                return list(self)

        class Session:
            def __init__(self, model, providers):
                self.providers = providers

            def run(self, outputs, feeds):
                expected = ["req_bio_logits", "support_logits", "evidence_logits"]
                if outputs != expected or feeds["resume_mask"] != [[0., 0., 0., 1., 0.]]:
                    raise AssertionError("Unexpected reader graph inputs")
                return [Tensor([Tensor([[0, 0, 0, 0, 0]] * 5)]), Tensor([[8, 0, 0, 0]]), Tensor([[0] * 5])]

            def get_providers(self):
                return self.providers

        with tempfile.TemporaryDirectory() as directory:
            path = self.write_pack(directory)
            backend = OnnxBackend(path)
            with patch.dict(sys.modules, {"onnxruntime": SimpleNamespace(InferenceSession=Session)}):
                backend.load()
            result = backend.score(ReaderInput([1, 3, 2, 3, 2], 3, [[0, 1, 0, 0, 0]]))
            self.assertEqual(result.support, [[8, 0, 0, 0]])
            self.assertEqual(backend.get_info()["runtime"], "CPUExecutionProvider")
            backend.dispose()

    @staticmethod
    def write_pack(directory):
        root = Path(directory)
        model = root / "localats-v1-fixture.onnx"
        data = b"v1!"
        model.write_bytes(data)
        (root / "tokenizer.json").write_text(json.dumps({"model": {"type": "BPE", "vocab": {}}}), encoding="utf-8")
        (root / "model_manifest.json").write_text(json.dumps({
            "schemaVersion": "localats.model.v1", "id": "localats-v1-fixture", "version": "1.0.0", "filename": model.name,
            "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest(), "maxTokens": 7999,
            "calibration": {"temperature": 1., "classBias": [0, 0, 0, 0]},
        }), encoding="utf-8")
        return model
