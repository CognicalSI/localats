"""Offline UTF-8 text audits and model pack status for localats-py."""

import argparse
from datetime import date, datetime, timezone
import json
import os
from pathlib import Path
import re
from stat import S_ISDIR, S_ISREG
import sys

from . import LocalATS
from .backends.pack import open_regular_file, read_pack_record, verify_file, verify_pinned_manifest
from .router import DEFAULT_PACK_CATALOG, LOCALATS_V1_EXECUTION_PROFILE, resolve_model_pack


_RUNTIME = "python-onnx"
_PROFILE = LOCALATS_V1_EXECUTION_PROFILE
_MAX_FILE_BYTES = 25 * 1024 * 1024
_COVERAGE_FIELDS = (
    "matchScore", "verdict", "requiredSupported", "requiredTotal", "preferredSupported", "preferredTotal",
)


class _CliError(Exception):
    def __init__(self, code, message, *, action=None, routing=None):
        super().__init__(message)
        self.code = code
        self.action = action
        self.routing = routing

    def to_dict(self):
        result = {
            "schemaVersion": "localats.tool.error.v1", "code": self.code, "message": str(self), "retryable": False,
        }
        if self.action is not None:
            result["action"] = self.action
        if self.routing is not None:
            for key in ("supportedLanguages", "supportedSegments", "availableModels"):
                result[key] = self.routing[key]
        return result


class _Parser(argparse.ArgumentParser):
    def error(self, _message):
        # argparse diagnostics can echo an arbitrary option or path.
        raise _CliError("PARSE_FAILED", "Invalid command arguments. See localats-py --help.")


def _parser():
    parser = _Parser(prog="localats-py", description="Run LocalATS audits offline.", allow_abbrev=False)
    commands = parser.add_subparsers(dest="command", required=True)
    audit = commands.add_parser("audit", help="Audit two UTF-8 text files.", allow_abbrev=False)
    audit.add_argument("resume", help="UTF-8 résumé file.")
    audit.add_argument("job", help="UTF-8 job description file.")
    audit.add_argument("--language", default="auto")
    audit.add_argument("--segment", default="auto")
    audit.add_argument("--model", default="auto")
    audit.add_argument("--allow-fallback", action="store_true")
    audit.add_argument("--policy", choices=("strict", "balanced"), default=_PROFILE["policy"])
    audit.add_argument("--date", help="Evaluation date (YYYY-MM-DD). Defaults to today UTC.")
    audit.add_argument("--include-quotes", action="store_true", help="Include report text and source quotations.")
    status = commands.add_parser("model-status", help="Check local pack integrity.", allow_abbrev=False)
    for command in (audit, status):
        command.add_argument("--model-dir", help="Directory containing the model, tokenizer and manifest.")
        command.add_argument("--json", action="store_true", help="Write a JSON result to standard output.")
    return parser


def _evaluation_date(value):
    if value is None:
        return datetime.now(timezone.utc).date().isoformat()
    try:
        if re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
            return date.fromisoformat(value).isoformat()
    except ValueError:
        pass
    raise _CliError("PARSE_FAILED", "The evaluation date must be a calendar date in YYYY-MM-DD form.")


def _read_text(path, char_limit):
    if path.startswith(("//", "\\\\")):
        raise _CliError("ACCESS_DENIED", "The input file must use a local path.")
    try:
        with open_regular_file(path) as (handle, info):
            if info.st_size > _MAX_FILE_BYTES:
                raise _CliError("FILE_LIMIT_EXCEEDED", "The input exceeds 25 MiB.")
            data = handle.read(_MAX_FILE_BYTES + 1)
    except (OSError, ValueError):
        raise _CliError("ACCESS_DENIED", "The input file could not be read as a regular file.") from None
    if len(data) > _MAX_FILE_BYTES:
        raise _CliError("FILE_LIMIT_EXCEEDED", "The input exceeds 25 MiB.")
    try:
        content = data.decode("utf-8-sig")
    except UnicodeError:
        raise _CliError("PARSE_FAILED", "The input is not valid UTF-8 text.") from None
    if not content.strip() or "\0" in content:
        raise _CliError("PARSE_FAILED", "The input must contain nonempty UTF-8 text.")
    if len(content) > char_limit:
        raise _CliError("FILE_LIMIT_EXCEEDED", "The input exceeds the document text limit.")
    return content


def _model_root(option):
    custom = option if option is not None else os.environ.get("LOCALATS_MODEL_DIR")
    if custom is not None:
        if not custom or "\0" in custom or custom.startswith(("//", "\\\\")):
            raise _CliError("ACCESS_DENIED", "The model directory must be a local path.")
        return Path(custom).expanduser(), "custom"
    xdg = Path(os.environ.get("XDG_CACHE_HOME", ""))
    cache = xdg if xdg.is_absolute() else Path.home() / ".cache"
    return cache / "localats" / "models", "default"


def _pack_identity(pack):
    manifest = pack["manifest"]
    return {
        "modelId": pack["id"], "modelVersion": pack["version"],
        "modelSha256": manifest["sha256"], "tokenizerSha256": manifest["tokenizerSha256"],
    }


def _pack_directory(root, location, pack):
    paths = [root]
    if location == "default":
        paths += [root / pack["id"], root / pack["id"] / pack["version"]]
    directory = paths[-1]
    names = ["model_manifest.json", "tokenizer.json", pack["manifest"]["filename"]]
    if location == "default":
        names.append("ready.json")
    try:
        for path in paths:
            if not S_ISDIR(path.lstat().st_mode):
                raise ValueError("Model pack directory is not a directory")
    except FileNotFoundError:
        return None

    present = 0
    for name in names:
        try:
            info = (directory / name).lstat()
        except FileNotFoundError:
            continue
        if not S_ISREG(info.st_mode):
            raise ValueError("Invalid model pack file")
        present += 1
    if location == "custom" and not present:
        return None
    if present != len(names):
        raise ValueError("Incomplete model pack")

    verify_pinned_manifest(directory, pack["manifest"])
    if location == "default":
        marker = {**_pack_identity(pack), "executionProfileId": _PROFILE["id"], "runtime": "node-cpu"}
        if read_pack_record(directory / "ready.json") != marker:
            raise ValueError("Invalid model pack ready marker")
    return directory


def _project_audit(report, pack, routing, include_quotes):
    result = {
        "schemaVersion": "localats.tool.audit.v1",
        "routing": routing,
        "engine": {
            "modelId": pack["id"], "modelVersion": pack["version"],
            "runtime": _RUNTIME, "executionProfileId": _PROFILE["id"],
        },
        "privacyApplied": not include_quotes,
    }
    if include_quotes:
        return {**result, "kind": "full", "report": report.to_dict()}
    score = report.score.to_dict()
    return {
        **result, "kind": "summary", "evaluationDate": report.evaluation_date,
        "score": {
            **{key: score[key] for key in _COVERAGE_FIELDS},
            "mandatoryGaps": len(score["mandatoryGaps"]),
            "coverageComplete": report.document_diagnostics.get("coverageComplete") is True,
        },
    }


def _audit(args, root, location):
    evaluation_date = _evaluation_date(args.date)
    resume = _read_text(args.resume, 200_000)
    job = _read_text(args.job, 20_000)
    route = resolve_model_pack({
        "jdText": job, "resumeText": resume, "runtime": _RUNTIME, "catalog": DEFAULT_PACK_CATALOG,
        "language": args.language, "segment": args.segment, "model": args.model,
        "allow_fallback": args.allow_fallback,
    })
    if not route["ok"]:
        error = route["error"]
        raise _CliError(error["code"], error["message"], routing=error)
    pack = route["pack"]
    try:
        directory = _pack_directory(root, location, pack)
        if directory is None:
            raise _CliError(
                "MODEL_NOT_INSTALLED", "A verified LocalATS model pack is required.",
                action=f"Run: localats model install {pack['id']}",
            )
        manifest = pack["manifest"]
        reader = LocalATS.from_onnx(
            directory / manifest["filename"], manifest=manifest, tokenizer_bytes=pack["tokenizerBytes"],
            providers=("CPUExecutionProvider",), policy=_PROFILE["policy"], max_tokens=_PROFILE["maxTokens"],
            window_max_tokens=_PROFILE["windowMaxTokens"], window_overlap_tokens=_PROFILE["windowOverlapTokens"],
        )
    except ImportError:
        raise _CliError(
            "MODEL_NOT_READY", "ONNX Runtime is unavailable.", action="Install the localats[onnx] extra.",
        ) from None
    except _CliError:
        raise
    except Exception:
        # Backend errors can include full paths and native exception messages.
        raise _CliError("MODEL_INTEGRITY_FAILED", "The model pack could not be verified or loaded.") from None
    with reader:
        report = reader.audit(resume=resume, job_description=job, evaluation_date=evaluation_date, policy=args.policy)
    return (0 if report.score.verdict == "Strong Match" else 2), _project_audit(
        report, pack, route["routing"], args.include_quotes,
    )


def _model_status(root, location):
    available = [pack for pack in DEFAULT_PACK_CATALOG
                 if pack["status"] == "available" and _RUNTIME in pack["capabilities"]["runtimes"]]
    installed = []
    for pack in available:
        manifest = pack["manifest"]
        try:
            directory = _pack_directory(root, location, pack)
            if directory is None:
                integrity = "missing"
            else:
                verify_file(directory / manifest["filename"], manifest)
                verify_file(directory / "tokenizer.json", {
                    "bytes": pack["tokenizerBytes"], "sha256": manifest["tokenizerSha256"],
                })
                integrity = "verified"
        except (OSError, ValueError):
            integrity = "failed"
        installed.append({**_pack_identity(pack), "integrity": integrity})
    ready = any(pack["integrity"] == "verified" for pack in installed)
    failed = any(pack["integrity"] == "failed" for pack in installed)
    return (1 if failed else 0 if ready else 2), {
        "schemaVersion": "localats.tool.model-status.v1", "activeSession": None,
        "installedModels": installed, "availableModels": available,
        "plannedModels": [pack for pack in DEFAULT_PACK_CATALOG if pack["status"] == "planned"],
        "supportedLanguages": sorted({lang for pack in available for lang in pack["languages"]}),
        "supportedSegments": sorted({segment for pack in available for segment in pack["segments"]}),
        "offlineReady": ready, "cacheLocationKind": location,
    }


def _render(payload, as_json):
    if as_json or payload.get("kind") == "full":
        print(json.dumps(payload, allow_nan=False))
    elif payload["schemaVersion"] == "localats.tool.error.v1":
        print(payload["message"], file=sys.stderr)
        if "action" in payload:
            print(payload["action"], file=sys.stderr)
    elif payload["schemaVersion"] == "localats.tool.model-status.v1":
        for pack in payload["installedModels"]:
            print(f"{pack['modelId']}: {pack['integrity']}")
    else:
        score = payload["score"]
        print(f"{score['verdict']} ({score['matchScore']}%)")
        if payload["routing"]["fallbackUsed"]:
            print(payload["routing"]["warning"])


def main(argv=None) -> int:
    values = list(sys.argv[1:] if argv is None else argv)
    # Detect machine-readable mode even when arguments cannot be parsed.
    as_json = "--json" in values[:values.index("--")] if "--" in values else "--json" in values
    try:
        args = _parser().parse_args(values)
        root, location = _model_root(args.model_dir)
        code, payload = _audit(args, root, location) if args.command == "audit" else _model_status(root, location)
        _render(payload, args.json)
        return code
    except SystemExit as error:
        return int(error.code)
    except _CliError as error:
        failure = error
    except KeyboardInterrupt:
        failure = _CliError("CANCELLED", "The operation was cancelled.")
    except Exception:
        failure = _CliError("PARSE_FAILED", "The operation could not be completed.")
    _render(failure.to_dict(), as_json)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
