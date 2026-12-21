import base64
import json
from pathlib import Path
import platform
import sys

import numpy as np
import onnxruntime as ort

from localats import LocalATS
from localats.backends.onnx_backend import OnnxBackend
from localats.inference.windowing import plan_windows
from localats.pipeline import plan_job_batches
from localats.router import LOCALATS_V1_EXECUTION_PROFILE
from localats.types import ReaderInput


def encode(values):
    return base64.b64encode(np.asarray(values, dtype="<f4").tobytes()).decode()


def main():
    fixture_path, pack_path = map(Path, sys.argv[1:])
    fixture = json.loads(fixture_path.read_text(encoding="utf-8"))
    manifest = json.loads((pack_path / "model_manifest.json").read_text(encoding="utf-8"))
    profile = LOCALATS_V1_EXECUTION_PROFILE
    backend = OnnxBackend(pack_path, max_tokens=profile["maxTokens"], window_max_tokens=profile["windowMaxTokens"],
                          window_overlap_tokens=profile["windowOverlapTokens"])
    coverage = []
    with LocalATS(backend=backend, policy=profile["policy"]) as engine:
        for item in (case for case in fixture["cases"] if case["op"] == "multi_window"):
            tokenizer = backend.tokenizer
            job = item["job"]
            job += "x" * (item.get("jdTokenTarget", len(tokenizer.encode(job))) - len(tokenizer.encode(job)))
            batches = plan_job_batches(job, tokenizer.tokenize(job), profile["maxTokens"] * 35 // 100)
            capacity = profile["maxTokens"] - max(len(batch["tokens"]) for batch in batches) - 3
            resume = item["resume"]
            resume += "x" * (capacity + item["resumeDelta"] - len(tokenizer.encode(resume)))
            resume_tokens = tokenizer.tokenize(resume)
            windows = plan_windows(resume, resume_tokens, capacity, profile["windowOverlapTokens"])
            job_ids = [token.id for token in batches[0]["tokens"]]
            probes = []
            for window in windows:
                selected = [token.id for token in resume_tokens[window["tokenStart"]:window["tokenEnd"]]]
                ids = [tokenizer.cls_id, *job_ids, tokenizer.sep_id, *selected, tokenizer.sep_id]
                output = backend.score(ReaderInput(ids, len(job_ids) + 2, [[float(i == 1) for i in range(len(ids))]]))
                probes.append({head: encode(getattr(output, head)) for head in ("bio", "support", "evidence")})
            reports = []
            for policy in item["policies"]:
                report = engine.audit(resume=resume, job_description=job, evaluation_date="2026-12-18", policy=policy).to_dict()
                diagnostics = report["documentDiagnostics"]
                findings = []
                for row in report["findings"]:
                    item_out = {key: row[key] for key in ("reqId", "text", "label", "necessity", "trace", "probabilities")}
                    item_out["evidence"] = [[span["charStart"], span["charEnd"], span["source"]] for span in row["evidenceSpans"]]
                    findings.append(item_out)
                reports.append(dict(policy=policy, score=report["score"], coverageComplete=diagnostics["coverageComplete"],
                                    jdTokens=diagnostics["jdTokens"], windowCount=diagnostics["windowCount"], findings=findings))
            coverage.append(dict(id=item["id"], capacity=capacity, resumeTokens=len(resume_tokens), probes=probes, reports=reports))
        provider = backend.session.get_providers()[0]
    print(json.dumps(dict(ort=ort.__version__, platform=sys.platform, arch=platform.machine(), provider=provider,
                          modelSha256=manifest["sha256"], tokenizerSha256=manifest["tokenizerSha256"], coverage=coverage)))


if __name__ == "__main__":
    main()
