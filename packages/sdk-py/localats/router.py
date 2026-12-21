"""Pure routing for qualified LocalATS v1 packs."""

from copy import deepcopy
import json
from pathlib import Path
import re
from types import MappingProxyType
from unicodedata import normalize

from .backends.pack import validate_manifest

_DATA = json.loads(Path(__file__).with_name("router-data.json").read_text(encoding="utf-8"))
ROUTER_VERSION = _DATA["routerVersion"]
LOCALATS_V1_EXECUTION_PROFILE = MappingProxyType({
    "id": "localats-v1-4096-strict", "maxTokens": 4096, "windowMaxTokens": 4096,
    "windowOverlapTokens": 256, "policy": "strict",
})
SUPPORTED_PIPELINES = ("tech-en-v1",)
_DEFAULT_PACK_CATALOG = (
    {
        "status": "available", "id": "localats-v1-32m-tech-en", "version": "1.1.0",
        "languages": ["en"], "segments": ["tech"], "tier": "browser-32m", "priority": 100,
        "manifest": {
            "schemaVersion": "localats.model.v1", "id": "localats-v1-32m-tech-en", "version": "1.1.0",
            "filename": "localats-v1-32m-tech-en.onnx", "bytes": 46292122,
            "sha256": "04752fe28e4cd5cc664b09fab98c4834db72491efd7054f29cd636ec1ef7a26c",
            "tokenizerSha256": "6c8aaa9a542084f2457eab775d4eeb51f92a70c0fd9de28d5edb0ddec3c08d30",
            "maxTokens": 7999, "windowMaxTokens": 4096, "windowOverlapTokens": 256,
            "calibration": {"temperature": 1.2531802920794555, "classBias": [0, 0, 0, 0]},
        },
        "tokenizerBytes": 3583228, "executionProfile": dict(LOCALATS_V1_EXECUTION_PROFILE),
        "capabilities": {
            "runtimes": ["browser-wasm", "node-cpu", "python-onnx"],
            "languagePairs": [{"job": "en", "resume": "en"}],
            "pipeline": {"pipelineId": "tech-en-v1", "rulesetVersion": "1.1.3"},
        },
        "downloadBaseUrl": "https://models.localats.com",
    },
    *(
        {"status": "planned", "id": f"{segment}-{region}", "priority": 0, "tier": "browser-32m",
         "languages": ["en"] if region == "en" else ["de", "es", "fr", "it", "nl", "pt"],
         "segments": [segment]}
        for segment in ("tech", "legal", "marketing")
        for region in (("eu",) if segment == "tech" else ("en", "eu"))
    ),
)
DEFAULT_PACK_CATALOG = deepcopy(_DEFAULT_PACK_CATALOG)
_SLUG = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
_LANGUAGE_CODE = re.compile(r"[a-z]{2}")


def _words(text):
    return re.findall(r"[a-z\u00c0-\u024f]+", normalize("NFKC", text).lower())


def assess_language(text):
    tokens = _words(text)
    distinct = set(tokens)
    phrases = {" ".join(parts) for parts in zip(tokens, tokens[1:])}
    phrases.update(" ".join(parts) for parts in zip(tokens, tokens[1:], tokens[2:]))
    rankings = sorted((
        (code, len(distinct.intersection(markers["words"].split(" ")))
         + 2 * len(phrases.intersection(markers["phrases"])))
        for code, markers in _DATA["languages"].items()
    ), key=lambda item: (-item[1], item[0]))
    (code, first), (_, second) = rankings[:2]
    detected = [lang for lang, weight in rankings
                if weight >= _DATA["languageEvidenceFloor"] and 2 * weight >= first]
    confidence = (min(1, first / _DATA["languageEvidenceTarget"]) * first / (first + second)
                  if first else 0)
    return {"primary": code if confidence >= _DATA["languageThreshold"] else "unknown",
            "detected": detected, "mixed": len(detected) > 1, "confidence": confidence}


def assess_segment(text):
    distinct = set(_words(text))
    rankings = sorted(((segment, len(distinct.intersection(markers.split(" "))))
                       for segment, markers in _DATA["segments"].items()),
                      key=lambda item: (-item[1], item[0]))
    (segment, first), (_, second) = rankings[:2]
    confidence = (min(1, first / _DATA["segmentEvidenceTarget"]) * first / (first + second)
                  if first else 0)
    return {"primary": segment if confidence >= _DATA["segmentThreshold"] else "unknown",
            "confidence": confidence}


def _matches(pattern, value):
    return isinstance(value, str) and bool(pattern.fullmatch(value))


def validate_pack_catalog(catalog):
    """Validate descriptor identities and semantic constraints across fields."""
    ids = set()
    for pack in catalog:
        model_id = pack["id"]
        if (not _matches(_SLUG, model_id) or model_id in ids or type(pack["priority"]) is not int
                or abs(pack["priority"]) >= 2**53 or not pack["languages"] or not pack["segments"]
                or any(not _matches(_LANGUAGE_CODE, code) for code in pack["languages"])
                or any(not _matches(_SLUG, segment) for segment in pack["segments"])
                or pack["status"] not in ("planned", "available")):
            raise ValueError("Invalid pack descriptor")
        ids.add(model_id)
        if pack["status"] == "planned":
            if pack.keys() - {"status", "id", "languages", "segments", "tier", "priority"}:
                raise ValueError("Planned packs cannot contain executable assets")
            continue
        manifest = validate_manifest(pack["manifest"])
        profile, capabilities = pack["executionProfile"], pack["capabilities"]
        maximum, window, overlap = (profile[key] for key in ("maxTokens", "windowMaxTokens", "windowOverlapTokens"))
        pairs = capabilities["languagePairs"]
        if (manifest["id"] != model_id or manifest["version"] != pack["version"]
                or not manifest.get("tokenizerSha256") or type(pack["tokenizerBytes"]) is not int
                or not 1 <= pack["tokenizerBytes"] < 2**53
                or any(type(value) is not int for value in (maximum, window, overlap))
                or not 8 <= window <= maximum <= manifest["maxTokens"] or not 0 <= overlap < window
                or not _matches(_SLUG, profile["id"]) or profile["policy"] not in ("strict", "balanced")
                or not capabilities["runtimes"] or any(
                    runtime not in ("browser-wasm", "node-cpu", "python-onnx", "python-torch")
                    or (runtime == "python-torch") != manifest["filename"].endswith(".safetensors")
                    for runtime in capabilities["runtimes"])
                or not pairs or any(pair["job"] not in pack["languages"] or pair["resume"] not in pack["languages"]
                                    for pair in pairs)):
            raise ValueError("Invalid available pack binding")


def resolve_model_pack(input):
    """Resolve a pack with the shared wire keys. Readiness belongs to the caller."""
    job, resume = input["jdText"], input.get("resumeText")
    if not isinstance(job, str) or (resume is not None and not isinstance(resume, str)):
        raise TypeError("JD and resume text must be strings")
    language, segment, model = (input.get(key, "auto") for key in ("language", "segment", "model"))
    fallback, runtime = input.get("allow_fallback", False), input["runtime"]
    catalog = input.get("catalog", _DEFAULT_PACK_CATALOG)
    pipelines = set(input.get("supportedPipelines", SUPPORTED_PIPELINES))
    validate_pack_catalog(catalog)
    available = [pack for pack in catalog if pack["status"] == "available"]

    def fail(code, message, pool=None):
        pool = available if pool is None else pool
        return {"ok": False, "error": {"code": code, "message": message,
                "supportedLanguages": sorted({lang for p in pool for lang in p["languages"]}),
                "supportedSegments": sorted({seg for p in pool for seg in p["segments"]}),
                "availableModels": sorted(p["id"] for p in pool if p["status"] == "available")}}

    if language != "auto" and not _matches(_LANGUAGE_CODE, language):
        return fail("UNSUPPORTED_LANGUAGE", "Choose a two-letter language code or auto.")
    if not _matches(_SLUG, segment):
        return fail("UNSUPPORTED_SEGMENT", "Choose a segment ID or auto.")
    if not _matches(_SLUG, model) or type(fallback) is not bool or runtime not in (
            "node-cpu", "browser-wasm", "python-onnx"):
        return fail("UNSUPPORTED_MODEL", "Choose a valid model and runtime, and a boolean allow_fallback.")
    eligible_runtime = [p for p in available if runtime in p["capabilities"]["runtimes"]]

    def supports_pipeline(pack):
        pipe = pack["capabilities"]["pipeline"]
        return (pipe["pipelineId"] in pipelines
                and (pipe["pipelineId"] != "tech-en-v1" or pipe["rulesetVersion"] == "1.1.3"))

    candidates = [p for p in eligible_runtime if supports_pipeline(p)]
    if model != "auto":
        pinned = next((p for p in eligible_runtime if p["id"] == model), None)
        if pinned is None:
            return fail("UNSUPPORTED_MODEL", "The requested model is unavailable for this runtime.", candidates)
        if not supports_pipeline(pinned):
            return fail("UNSUPPORTED_PIPELINE", "The model's pipeline is unqualified.", candidates)
        candidates = [pinned]
    if not candidates:
        if eligible_runtime:
            return fail("UNSUPPORTED_PIPELINE", "No qualified pipeline is available for this runtime.", candidates)
        return fail("UNSUPPORTED_MODEL", "No executable pack is available for this runtime.", candidates)

    job_language = assess_language(job)
    resume_language = assess_language(resume) if resume is not None else None
    assessments = [job_language, resume_language] if resume_language else [job_language]
    if language == "auto" and any(item["primary"] == "unknown" for item in assessments):
        return fail("LANGUAGE_UNCERTAIN", "Select a language or provide fuller prose.", candidates)
    if language != "auto" and any(item["primary"] != language and item["confidence"] >= _DATA["conflictThreshold"]
                                  for item in assessments):
        return fail("UNSUPPORTED_LANGUAGE", "The selected language conflicts with the detected prose.", candidates)
    effective_job = job_language["primary"] if language == "auto" else language
    effective_resume = None if resume_language is None else (
        resume_language["primary"] if language == "auto" else language)
    language_matches = [pack for pack in candidates if any(
        pair["job"] == effective_job and (effective_resume is None or pair["resume"] == effective_resume)
        for pair in pack["capabilities"]["languagePairs"])]
    if not language_matches:
        known_language = any(effective_job in pack["languages"] for pack in candidates)
        if effective_resume is not None and (effective_job != effective_resume or known_language):
            return fail("UNSUPPORTED_LANGUAGE_PAIR", "The job and resume language pair is unqualified.", candidates)
        return fail("UNSUPPORTED_LANGUAGE", "The requested language is unqualified.", candidates)

    job_segment = assess_segment(job)
    target = job_segment["primary"] if segment == "auto" else segment
    if segment == "auto" and target == "unknown" and not fallback:
        return fail("SEGMENT_UNCERTAIN", "Select a segment or explicitly allow exploratory segment fallback.", language_matches)
    exact = ([] if segment == "auto" and target == "unknown"
             else [pack for pack in language_matches if target in pack["segments"]])
    if not exact and not fallback:
        return fail("UNSUPPORTED_SEGMENT", "The segment is unsupported. Enable allow_fallback for exploratory scoring.",
                    language_matches)
    pack = min(exact or language_matches, key=lambda p: (-p["priority"], p["id"]))
    routing = {"routerVersion": ROUTER_VERSION, "jobLanguage": job_language, "jobSegment": job_segment,
               "effectiveJobLanguage": effective_job, "targetSegment": target, "fallbackUsed": not exact}
    if resume_language is not None:
        routing.update(resumeLanguage=resume_language, effectiveResumeLanguage=effective_resume)
    if not exact:
        routing["warning"] = "This model is unbenchmarked outside its specialty."
    return {"ok": True, "pack": deepcopy(pack), "routing": routing}


resolveModelPack = resolve_model_pack
