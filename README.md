# LocalATS

Local-first, evidence-backed résumé and job-description matching from Cognical Labs. LocalATS processes documents on your machine or in your browser. If you use an MCP host, that host controls where it sends tool results.

## Release status

The [browser checker](https://app.localats.com/) and its WebMCP integration are staged for release. In compatible Chrome sessions, the agent tools use a verified cached neural pack, share coverage summaries, and leave the pack download to the user.

The packages and skill in this repository use the [Apache-2.0 license](LICENSE).

| Package or tool | Version or entry point | Status |
|---|---|---|
| [TypeScript SDK](packages/sdk-ts/) | `@cognical/localats@1.1.3` | [Live on npm](https://www.npmjs.com/package/@cognical/localats/v/1.1.3) |
| [Python SDK and CLI](packages/sdk-py/README.md) | `localats==1.1.3`, `localats-py` | [Live on PyPI](https://pypi.org/project/localats/1.1.3/) |
| [Local stdio MCP server and Node CLI](packages/mcp-server/README.md) | `@cognical/localats-mcp@1.1.3`, `localats-mcp`, `localats` | [Live on npm](https://www.npmjs.com/package/@cognical/localats-mcp/v/1.1.3) |
| [Open Agent Skill](skills/localats/SKILL.md) | `skills/localats/SKILL.md` | In this checkout |
| [Shared schemas and conformance fixtures](packages/spec/) | `packages/spec` | In this checkout |

The v1 pack serves English technology roles. The Node CLI and MCP server allow file access only in directories granted with `--allow-dir`, with a limit of 25 MiB per file. Returning quotes, extracted text or original filenames also requires `--allow-document-text` and a matching request. The Python CLI reads UTF-8 text files and uses ONNX Runtime on CPU.

With the Node package installed locally, provision the managed cache explicitly with `localats model install localats-v1-32m-tech-en`. MCP tool calls run offline without downloading models. Use `--model-dir` to point to a verified read-only pack and run offline.

## Development checks

Run these checks from the workspace root.

```sh
npm ci
npm run build
npm test
PYTHONPATH=packages/sdk-py python3 -m unittest discover -s packages/sdk-py/conformance_tests
```

Use Node 22.13 or later and Python 3.10 or later. For native cross-runtime parity, point `LOCALATS_PARITY_PYTHON` to an isolated Python environment with ONNX Runtime installed.

## Links

- [Website and benchmarks](https://localats.com/)
- [Agent reference](https://localats.com/llms-full.txt)
