from contextlib import redirect_stderr, redirect_stdout
from copy import deepcopy
from hashlib import sha256
from importlib.util import find_spec
import io
import json
import os
from pathlib import Path
from shutil import copytree, ignore_patterns
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from localats import cli


_PACKAGE = Path(__file__).resolve().parents[1]
_SCHEMAS = _PACKAGE.parent / "spec" / "schema"
_MODEL = b"local fixture"
_TOKENIZER = b'{"model":{"type":"BPE","vocab":{}}}'
_EN_JOB = (
    "We are looking for an engineer who will build software services for our team.\n"
    "\nRequirements\n- Experience with Python\n"
)
_PRIVATE = "private.sentinel@example.test"
_EN_RESUME = (
    f"Engineer\n{_PRIVATE}\n\nExperience\nEngineer | Jan 2017 - Dec 2023\n"
    "I built software with Python for our team and implemented APIs that run in production."
)
_DE = (
    "Wir suchen eine Person für die Entwicklung von Software mit der Verantwortung für unsere Plattform. "
    "Sie haben Erfahrung mit der Arbeit im Team und mit der Entwicklung."
)


class _Tensor(list):
    def tolist(self):
        return list(self)


class _SyntheticSession:
    def __init__(self, model, providers, support):
        if model != _MODEL or providers != ["CPUExecutionProvider"]:
            raise AssertionError("Expected the verified graph and CPU provider")
        self.support = support

    def get_providers(self):
        return ["CPUExecutionProvider"]

    def run(self, _outputs, feeds):
        length = len(feeds["input_ids"][0])
        count = len(feeds["req_membership"])
        if length > 4096:
            raise AssertionError("Input exceeds the qualified token profile")
        return (_Tensor([_Tensor([[1, 0, 0, 0, 0]] * length)]),
                _Tensor([self.support] * count), _Tensor([[0] * length] * count))


class TestLocalAtsCli(unittest.TestCase):
    def setUp(self):
        self.directory = TemporaryDirectory(prefix="localats-cli-")
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.model = self.root / "pack"
        self.resume, self.job = (self.root / name for name in ("resume.txt", "job.txt"))
        self.resume.write_text(_EN_RESUME, encoding="utf-8")
        self.job.write_text(_EN_JOB, encoding="utf-8")
        self.pack = deepcopy(next(pack for pack in cli.DEFAULT_PACK_CATALOG if pack["status"] == "available"))
        manifest = self.pack["manifest"]
        manifest.update(bytes=len(_MODEL), sha256=sha256(_MODEL).hexdigest(),
                        tokenizerSha256=sha256(_TOKENIZER).hexdigest())
        self.pack["tokenizerBytes"] = len(_TOKENIZER)
        planned = tuple(pack for pack in cli.DEFAULT_PACK_CATALOG if pack["status"] == "planned")
        for context in (patch.object(cli, "DEFAULT_PACK_CATALOG", (self.pack, *planned)),
                        patch.dict(os.environ, {"LOCALATS_MODEL_DIR": str(self.model)})):
            context.start()
            self.addCleanup(context.stop)

    def invoke(self, *args):
        stdout = io.StringIO()
        stderr = io.StringIO()
        with redirect_stdout(stdout), redirect_stderr(stderr):
            result = cli.main([*args, "--json"])
        raw = stdout.getvalue()
        self.assertEqual(stderr.getvalue(), "")
        self.assertNotIn(self.directory.name, raw)
        return result, json.loads(raw)

    def audit(self, *args):
        return self.invoke("audit", str(self.resume), str(self.job), "--date", "2026-12-18", *args)

    def write_pack(self, directory=None):
        directory = self.model if directory is None else directory
        directory.mkdir(parents=True, exist_ok=True)
        path = directory / self.pack["manifest"]["filename"]
        path.write_bytes(_MODEL)
        (directory / "tokenizer.json").write_bytes(_TOKENIZER)
        (directory / "model_manifest.json").write_text(json.dumps(self.pack["manifest"]), encoding="utf-8")
        return path

    def runtime(self, support):
        return patch.dict(sys.modules, {"onnxruntime": SimpleNamespace(
            InferenceSession=lambda model, providers: _SyntheticSession(model, providers, support),
        )})

    def test_audit_exit_codes_and_summary_privacy(self):
        self.write_pack()
        for support, code, verdict in (
            ([8, 0, 0, 0], 0, "Strong Match"), ([0, 0, 0, 8], 2, "Not Strong Match"),
        ):
            with self.subTest(verdict=verdict), self.runtime(support):
                actual, payload = self.audit("--policy", "balanced")
                self.assertEqual(actual, code)
                self.assertEqual(payload["score"]["verdict"], verdict)
                self.assertEqual(payload["kind"], "summary")
                self.assertTrue(payload["privacyApplied"])
                self.assertEqual(payload["engine"]["runtime"], "python-onnx")
                self.assertEqual(payload["engine"]["executionProfileId"], "localats-v1-4096-strict")
                self.assertNotIn(_PRIVATE, json.dumps(payload))
                self.assertNotIn("report", payload)

    def test_full_report_and_authorized_segment_fallback(self):
        self.write_pack()
        with self.runtime([8, 0, 0, 0]):
            code, payload = self.audit("--include-quotes", "--model", self.pack["id"],
                                       "--segment", "legal", "--allow-fallback")
        self.assertEqual(code, 0)
        self.assertEqual(payload["kind"], "full")
        self.assertFalse(payload["privacyApplied"])
        self.assertEqual(payload["report"]["model"]["runtime"], "CPUExecutionProvider")
        self.assertTrue(payload["routing"]["fallbackUsed"])
        self.assertEqual(payload["routing"]["warning"], "This model is unbenchmarked outside its specialty.")
        self.assertEqual(payload["report"]["score"]["verdict"], "Strong Match")
        self.assertIn("Experience with Python", [finding["text"] for finding in payload["report"]["findings"]])

    def test_router_errors_precede_model_loading(self):
        for resume, job, flags, expected in (
            (_DE, _DE, (), "UNSUPPORTED_LANGUAGE"),
            (_DE, _EN_JOB, (), "UNSUPPORTED_LANGUAGE_PAIR"),
            (_EN_RESUME, _EN_JOB, ("--segment", "legal"), "UNSUPPORTED_SEGMENT"),
            (_EN_RESUME, _EN_JOB, ("--model", "legal-en"), "UNSUPPORTED_MODEL"),
        ):
            with self.subTest(expected=expected), patch.object(cli.LocalATS, "from_onnx") as open_model:
                self.resume.write_text(resume, encoding="utf-8")
                self.job.write_text(job, encoding="utf-8")
                code, error = self.audit(*flags)
                self.assertEqual(code, 1)
                self.assertEqual(error["code"], expected)
                self.assertEqual(error["supportedLanguages"], ["en"])
                self.assertEqual(error["availableModels"], [self.pack["id"]])
                open_model.assert_not_called()

    def test_audit_missing_and_invalid_pack_exit_codes(self):
        code, error = self.audit()
        self.assertEqual((code, error["code"]), (1, "MODEL_NOT_INSTALLED"))
        self.assertIn(self.pack["id"], error["action"])
        for asset, replacement in (
            (self.pack["manifest"]["filename"], b"X" * len(_MODEL)),
            ("tokenizer.json", b"X" * len(_TOKENIZER)),
            ("tokenizer.json", b"X" * (len(_TOKENIZER) + 1)),
            ("model_manifest.json", json.dumps({**self.pack["manifest"], "sha256": "f" * 64}).encode()),
        ):
            with self.subTest(asset=asset, size=len(replacement)):
                self.write_pack()
                (self.model / asset).write_bytes(replacement)
                with patch.dict(sys.modules, {"onnxruntime": None}):
                    code, error = self.audit()
                self.assertEqual((code, error["code"]), (1, "MODEL_INTEGRITY_FAILED"))

    def test_file_limit_calendar_and_structured_parse_errors_are_sanitized(self):
        checks = [
            (("audit", str(self.resume), str(self.job), "--date", "2025-02-29"), "PARSE_FAILED"),
            (("audit", str(self.resume), str(self.job), "--date", "20251218"), "PARSE_FAILED"),
            (("audit", str(self.resume), str(self.job), "--policy", _PRIVATE), "PARSE_FAILED"),
            (("audit", str(self.resume), str(self.job), f"--{_PRIVATE}"), "PARSE_FAILED"),
            (("audit", str(self.root / _PRIVATE), str(self.job)), "ACCESS_DENIED"),
        ]
        for values, expected in checks:
            with self.subTest(expected=expected, values=values):
                code, error = self.invoke(*values)
                self.assertEqual((code, error["code"]), (1, expected))
                self.assertNotIn(_PRIVATE, json.dumps(error))
        self.resume.write_bytes(b"\xff")
        self.assertEqual(self.audit()[1]["code"], "PARSE_FAILED")
        self.resume.write_bytes(b"")
        self.assertEqual(self.audit()[1]["code"], "PARSE_FAILED")
        with self.resume.open("wb") as handle:
            handle.truncate(25 * 1024 * 1024 + 1)
        self.assertEqual(self.audit()[1]["code"], "FILE_LIMIT_EXCEEDED")

    def test_status_matrix_with_read_only_custom_directory(self):
        self.model.mkdir()
        code, status = self.invoke("model-status", "--model-dir", str(self.model))
        self.assertEqual((code, status["installedModels"][0]["integrity"]), (2, "missing"))
        self.assertFalse(status["offlineReady"])
        model_file = self.write_pack()
        files = list(self.model.iterdir())
        before = {path.name: path.stat().st_mtime_ns for path in files}
        with patch.dict(sys.modules, {"onnxruntime": None}):
            code, status = self.invoke("model-status")
        self.assertEqual((code, status["installedModels"][0]["integrity"]), (0, "verified"))
        self.assertTrue(status["offlineReady"])
        self.assertEqual(status["cacheLocationKind"], "custom")
        self.assertIsNone(status["activeSession"])
        self.assertEqual({path.name: path.stat().st_mtime_ns for path in self.model.iterdir()}, before)
        model_file.write_bytes(b"X" * len(_MODEL))
        code, status = self.invoke("model-status")
        self.assertEqual((code, status["installedModels"][0]["integrity"]), (1, "failed"))

    def test_managed_cache_uses_the_node_ready_marker(self):
        version = self.root / "localats" / "models" / self.pack["id"] / self.pack["version"]
        self.write_pack(version)
        with patch.dict(os.environ, {"XDG_CACHE_HOME": str(self.root)}):
            del os.environ["LOCALATS_MODEL_DIR"]
            code, status = self.invoke("model-status")
            self.assertEqual((code, status["installedModels"][0]["integrity"]), (1, "failed"))
            (version / "ready.json").write_text(json.dumps({
                "modelId": self.pack["id"], "modelVersion": self.pack["version"],
                "modelSha256": self.pack["manifest"]["sha256"], "tokenizerSha256": self.pack["manifest"]["tokenizerSha256"],
                "executionProfileId": "localats-v1-4096-strict", "runtime": "node-cpu",
            }), encoding="utf-8")
            code, status = self.invoke("model-status")
            self.assertEqual((code, status["cacheLocationKind"], status["offlineReady"]), (0, "default", True))

    @unittest.skipUnless(find_spec("jsonschema"), "jsonschema is needed to validate frozen output schemas")
    def test_json_matches_the_frozen_output_schemas(self):
        from jsonschema import Draft202012Validator
        from referencing import Registry, Resource

        schemas = [json.loads(path.read_text(encoding="utf-8")) for path in _SCHEMAS.glob("*.schema.json")]
        registry = Registry().with_resources((schema["$id"], Resource.from_contents(schema)) for schema in schemas)
        validators = {schema["$id"]: Draft202012Validator(
            schema, registry=registry, format_checker=Draft202012Validator.FORMAT_CHECKER,
        ) for schema in schemas}
        self.write_pack()
        def validate(payload, name):
            validators[f"urn:localats:spec:{name}"].validate(payload)

        with self.runtime([8, 0, 0, 0]):
            validate(self.audit()[1], "tool-audit-v1")
            validate(self.audit("--include-quotes")[1], "tool-audit-v1")
        validate(self.invoke("model-status")[1], "tool-model-status-v1")
        for error in (self.invoke("audit")[1], self.audit("--segment", "legal")[1]):
            validate(error, "tool-error-v1")


class TestPythonPackaging(unittest.TestCase):
    @unittest.skipUnless(find_spec("build") and find_spec("setuptools"), "build and setuptools are needed for packaging")
    def test_wheel_and_sdist_include_cli_and_assets(self):
        with TemporaryDirectory(prefix="localats-py-build-") as temporary:
            directory = Path(temporary)
            source = directory / "source"
            copytree(_PACKAGE, source, ignore=ignore_patterns("__pycache__", ".cache", "*.egg-info", "build", "dist"))
            output = directory / "dist"
            result = subprocess.run(
                [sys.executable, "-m", "build", "--no-isolation", "--outdir", str(output), str(source)],
                capture_output=True, text=True, timeout=90, check=False,
            )
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            data = ["localats/cli.py", "localats/tech-skills.json", "localats/router-data.json", "localats/py.typed"]
            with ZipFile(next(output.glob("*.whl"))) as wheel:
                names = wheel.namelist()
                self.assertTrue(set(data).issubset(names))
                self.assertTrue(any(name.endswith(".dist-info/licenses/LICENSE") for name in names))
                script = next(name for name in names if name.endswith(".dist-info/entry_points.txt"))
                self.assertIn(b"localats-py = localats.cli:main", wheel.read(script))
            with tarfile.open(next(output.glob("*.tar.gz"))) as source_archive:
                names = {member.split("/", 1)[1]: member for member in source_archive.getnames() if "/" in member}
                self.assertTrue(set(data + ["LICENSE", "README.md"]).issubset(names))
                script = next(member for name, member in names.items() if name.endswith(".egg-info/entry_points.txt"))
                with source_archive.extractfile(script) as entry_points:
                    self.assertIn(b"localats-py = localats.cli:main", entry_points.read())
