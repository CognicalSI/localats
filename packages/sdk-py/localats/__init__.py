"""Offline LocalATS v1 SDK."""
from threading import RLock

from .types import AuditReportV1, Policy, ReaderBackend
from .pipeline import audit as _audit
from .bpe_tokenizer import ByteLevelBpeTokenizer

__version__ = "1.1.3"
__all__ = ["LocalATS", "AuditReportV1", "ReaderBackend", "ByteLevelBpeTokenizer"]


class LocalATS:
    def __init__(self, *, backend: ReaderBackend, policy: Policy = "strict"):
        if policy not in ("strict", "balanced"):
            raise ValueError("Unknown LocalATS scoring policy")
        self._backend = backend
        self._policy = policy
        self._lock = RLock()
        self._closed = False
        try:
            backend.load()
        except Exception:
            backend.dispose()
            raise

    @classmethod
    def from_onnx(cls, path, *, policy: Policy = "strict", **options):
        from .backends.onnx_backend import OnnxBackend
        return cls(backend=OnnxBackend(path, **options), policy=policy)

    @classmethod
    def from_local(cls, directory, *, backend="torch", policy: Policy = "strict", **options):
        if backend == "torch":
            from .backends.torch_backend import Torch1BBackend
            return cls(backend=Torch1BBackend(directory, **options), policy=policy)
        if backend == "onnx":
            return cls.from_onnx(directory, policy=policy, **options)
        raise ValueError("Backend must be torch or onnx")

    def audit(self, *, resume: str | bytes, job_description: str, evaluation_date: str,
              cancellation=None, policy: Policy | None = None) -> AuditReportV1:
        def check():
            if cancellation is not None and cancellation():
                raise InterruptedError("LocalATS audit cancelled")

        with self._lock:
            if self._closed:
                raise RuntimeError("LocalATS is disposed")
            check()
            return _audit(self._backend, resume, job_description, evaluation_date, self._policy if policy is None else policy, check)

    def dispose(self):
        with self._lock:
            if not self._closed:
                self._closed = True
                self._backend.dispose()

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.dispose()
