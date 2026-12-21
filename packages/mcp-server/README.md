# LocalATS MCP

LocalATS compares resumes and job descriptions on your computer. The stdio server provides `audit_resume`, `batch_triage`, `extract_document`, and `model_status`. It requires Node.js 22.13 or newer and a verified LocalATS model pack. The tools operate offline and do not modify files.

## Configure a local MCP host

These examples pin `@cognical/localats-mcp@1.1.3`. They assume the package is already installed or available in the local npm cache. Replace both example paths with absolute paths. Restart the client after updating its configuration.

Use this `mcpServers` entry for Claude Desktop, Cursor, Gemini CLI, and LM Studio. In Antigravity, open the raw MCP configuration editor and add the entry there.

```json
{
  "mcpServers": {
    "localats": {
      "command": "npm",
      "args": [
        "exec", "--offline", "--yes", "--package=@cognical/localats-mcp@1.1.3", "--",
        "localats-mcp", "--allow-dir", "/path/to/documents", "--model-dir", "/path/to/model-pack"
      ]
    }
  }
}
```

See [Claude Desktop and Cursor configuration](https://py.sdk.modelcontextprotocol.io/get-started/real-host/), [Gemini CLI MCP configuration](https://geminicli.com/docs/tools/mcp-server/), and [LM Studio MCP configuration](https://lmstudio.ai/docs/app/plugins/mcp).

For VS Code, put the same command and arguments in `servers.localats` in `.vscode/mcp.json` and set `"type": "stdio"`. [VS Code MCP configuration](https://code.visualstudio.com/docs/copilot/reference/mcp-configuration)

For Codex, add this section to `~/.codex/config.toml`. [Codex MCP configuration](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)

```toml
[mcp_servers.localats]
command = "npm"
args = [
  "exec", "--offline", "--yes", "--package=@cognical/localats-mcp@1.1.3", "--",
  "localats-mcp", "--allow-dir", "/path/to/documents", "--model-dir", "/path/to/model-pack"
]
```

Ollama can provide a model to an MCP-capable host or bridge. The host launches LocalATS and routes tool calls over stdio.

## Provision a model

With `@cognical/localats-mcp@1.1.3` installed, run:

```sh
localats model install localats-v1-32m-tech-en
localats model-status --offline --json
```

Installation downloads and verifies the pinned model and tokenizer over HTTPS. The managed cache uses the pack ID and version as subdirectories. To use an existing flat pack containing the manifest, tokenizer, and ONNX model, pass `--model-dir /path/to/model-pack`. This location is read-only and implies `--offline`. The installer requires the managed cache and an online configuration. To use the same managed cache from a local MCP host, omit `--model-dir` in its configuration.

## Run the Node CLI

```sh
localats audit /path/to/documents/resume.txt /path/to/documents/job.txt --allow-dir /path/to/documents --json
localats triage /path/to/documents/resumes /path/to/documents/job.txt --allow-dir /path/to/documents --top-k 5 --json
localats extract /path/to/documents/resume.pdf --allow-dir /path/to/documents --diagnostics-only --json
localats --help
```

The audit and triage commands accept `--language`, `--segment`, and `--model` for routing, plus `--policy strict|balanced` and `--date YYYY-MM-DD`. Segment fallback requires `--allow-fallback`. Audit, triage, and status run offline using the managed cache or a verified `--model-dir`.

Terminal summaries omit document text and filenames. To request source quotes in structured output, pass `--allow-document-text --include-quotes --json` to audit. To request extracted text, pass `--allow-document-text --json` to extract and omit `--diagnostics-only`. Triage can include filenames in JSON when the operator permits text and supplies both `--no-summary-only` and `--no-redact-pii`.

| Command | Exit 0 | Exit 2 | Exit 1 |
| --- | --- | --- | --- |
| `model install` | Verified pack installed | | Error |
| `model-status` | Verified pack ready | Pack missing | Integrity failure or error |
| `audit` | Strong Match | Valid non-strong outcome | Error |
| `triage` | No candidate errors | Results with candidate errors | Fatal error or errors with zero scored candidates |
| `extract` | Extracted successfully | | Error |

## File access and disclosure

Grant document directories with `--allow-dir`. Access starts denied. Grant only directories protected from concurrent replacement by other local users. The broker checks canonical containment and reads regular files from their verified descriptors, with a 25 MiB per-file limit. [Node filesystem flags](https://nodejs.org/docs/latest-v22.x/api/fs.html#file-open-constants)

Audits and triage report coverage by default. `--allow-document-text` grants opt-in disclosure of quotes, extracted text, or filenames when explicitly requested in the tool arguments. If your MCP host sends tool responses to a cloud model, the information in those responses can leave your machine.

The parser and inference each use a dedicated child process. Child output is drained and discarded so it stays out of the JSON-RPC stream. OS-level filesystem and network confinement requires an external sandbox policy.

## Verify locally

Run `npm run build && npm test` in this package. For native Node and Python parity, install ONNX Runtime in an isolated Python environment and set `LOCALATS_PARITY_PYTHON` to that interpreter. Without a compatible Python ONNX Runtime, the parity test is skipped. The test uses the frozen multi-window fixtures and synthetic model weights.
