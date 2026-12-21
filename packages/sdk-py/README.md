# LocalATS for Python

LocalATS audits evidence in a résumé against a job description. This package includes
the Python SDK and the `localats-py` command-line interface. The CLI uses ONNX Runtime
on the CPU and accepts UTF-8 text files, up to 25 MiB per file and subject to the
résumé and job description text limits. Current model routing serves English
technology roles. The CLI uses the pinned `4096/4096/256` token profile with
`strict` scoring by default.

## Install and run

```sh
pip install "localats[onnx]"
localats-py model-status --model-dir ./model --json
localats-py audit resume.txt job.txt --model-dir ./model --date 2026-12-18 --json
```

Supply an existing, complete `localats-v1-32m-tech-en` pack with
`model_manifest.json`, `tokenizer.json` and the ONNX file. Use `--model-dir` or
`LOCALATS_MODEL_DIR` for the directory containing those files. With neither set,
the CLI checks the shared managed model cache under
`${XDG_CACHE_HOME:-$HOME/.cache}/localats/models`.

Both commands work offline and verify the manifest against the pinned release,
including the exact sizes and SHA-256 digests of the ONNX and tokenizer files.
`model-status` checks the artifacts without starting inference. If the model
is missing, provision the pack before running an audit.

The audit returns a summary by default. Use `--include-quotes` to include the
full report, which contains document text. `--language`, `--segment` and
`--model` accept explicit selectors or `auto`. Segment fallback can be enabled
with `--allow-fallback` for exploratory scoring. `--policy balanced` selects
balanced scoring. With no `--date`, the evaluation date is today in UTC.

| Command | Exit 0 | Exit 2 | Exit 1 |
| --- | --- | --- | --- |
| `audit` | Strong Match | Valid non-strong match | Error |
| `model-status` | Verified pack | Model missing | Error or integrity failure |

Treat scores as evidence summaries for human review.
