"""Local manifest validation and integrity checks shared by the optional runtimes."""
from contextlib import contextmanager
from hashlib import sha256
import json
from math import isfinite
import os
import re
from stat import S_ISREG


@contextmanager
def open_regular_file(path):
    """Read only regular files. On POSIX, opening a FIFO cannot block."""
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_BINARY", 0))
    try:
        info = os.fstat(fd)
        if not S_ISREG(info.st_mode):
            raise ValueError("Expected a regular file")
        with os.fdopen(fd, "rb", closefd=False) as handle:
            yield handle, info
    finally:
        os.close(fd)


def validate_manifest(m):
    calibration = m.get("calibration") or {}
    temperature = calibration.get("temperature")
    bias = calibration.get("classBias")
    valid_number = lambda value: type(value) in (int, float) and isfinite(value)
    model_id = m.get("id")
    valid_id = isinstance(model_id, str) and re.fullmatch(r"localats-v1-[a-z0-9]+(?:-[a-z0-9]+)*", model_id)
    valid_window = (m.get("windowMaxTokens") is None or (type(m.get("windowMaxTokens")) is int and 8 <= m["windowMaxTokens"] <= 7999))
    valid_overlap = (m.get("windowOverlapTokens") is None or (type(m.get("windowOverlapTokens")) is int and 0 <= m["windowOverlapTokens"] <= 7999))
    if (m.get("schemaVersion") != "localats.model.v1" or not valid_id
            or not re.fullmatch(r"1\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)", str(m.get("version")))
            or m.get("filename") not in (f"{model_id}.onnx", f"{model_id}.safetensors")
            or not re.fullmatch(r"[0-9a-f]{64}", str(m.get("sha256")))
            or type(m.get("bytes")) is not int or not 1 <= m["bytes"] < 2**53
            or "tokenizerSha256" in m and not re.fullmatch(r"[0-9a-f]{64}", str(m["tokenizerSha256"]))
            or type(m.get("maxTokens")) is not int or not 8 <= m["maxTokens"] <= 7999
            or not valid_window or not valid_overlap
            or ("reduce_range" in m and type(m["reduce_range"]) is not bool)
            or not valid_number(temperature) or temperature <= 0
            or not isinstance(bias, list) or len(bias) != 4 or not all(map(valid_number, bias))):
        raise ValueError("Invalid LocalATS v1 model manifest")
    return m


def read_manifest(directory, manifest=None):
    if manifest is None:
        manifest = directory / "model_manifest.json"
    if not isinstance(manifest, dict):
        from pathlib import Path
        manifest = json.loads(Path(manifest).read_bytes())
    return validate_manifest(manifest)


def read_pack(directory, manifest, tokenizer_path, *, tokenizer_bytes=None):
    manifest = read_manifest(directory, manifest)
    if tokenizer_bytes is None:
        raw = tokenizer_path.read_bytes()
        if manifest.get("tokenizerSha256") and sha256(raw).hexdigest() != manifest["tokenizerSha256"]:
            raise ValueError("Tokenizer SHA-256 mismatch")
    else:
        raw = read_verified_bytes(tokenizer_path, {"bytes": tokenizer_bytes, "sha256": manifest["tokenizerSha256"]})
    from ..bpe_tokenizer import ByteLevelBpeTokenizer
    return manifest, ByteLevelBpeTokenizer(json.loads(raw))


def verify_bytes(data, manifest):
    if len(data) != manifest["bytes"] or sha256(data).hexdigest() != manifest["sha256"]:
        raise ValueError("Model SHA-256 or size mismatch")


def read_verified_bytes(path, manifest):
    size = manifest["bytes"]
    with open_regular_file(path) as (handle, info):
        if info.st_size != size:
            raise ValueError("Model SHA-256 or size mismatch")
        data = handle.read(size + 1)
    verify_bytes(data, manifest)
    return data


def read_pack_record(path):
    limit = 64 * 1024
    with open_regular_file(path) as (handle, info):
        if info.st_size > limit:
            raise ValueError("Model pack metadata exceeds its size limit")
        data = handle.read(limit + 1)
    if len(data) > limit:
        raise ValueError("Model pack metadata exceeds its size limit")
    record = json.loads(data)
    if not isinstance(record, dict):
        raise ValueError("Invalid model pack metadata")
    return record


def verify_pinned_manifest(directory, expected):
    manifest = read_pack_record(directory / "model_manifest.json")
    if manifest != expected:
        raise ValueError("Model manifest does not match the pinned release")
    validate_manifest(manifest)


def verify_file(path, manifest):
    digest = sha256()
    size = manifest["bytes"]
    length = 0
    with open_regular_file(path) as (handle, info):
        if info.st_size != size:
            raise ValueError("Model SHA-256 or size mismatch")
        for chunk in iter(lambda: handle.read(min(1 << 20, size + 1 - length)), b""):
            length += len(chunk)
            if length > size:
                raise ValueError("Model SHA-256 or size mismatch")
            digest.update(chunk)
    if length != size or digest.hexdigest() != manifest["sha256"]:
        raise ValueError("Model SHA-256 or size mismatch")


def model_info(manifest, backend, runtime):
    return dict(id=manifest["id"], version=manifest["version"], sha256=manifest["sha256"],
                backend=backend, runtime=runtime)
