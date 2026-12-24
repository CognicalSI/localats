<div align="center">

<a href=".github/assets/logo-light.png#gh-light-mode-only"><img src=".github/assets/logo-light.png" alt="LocalATS" width="400"></a>
<a href=".github/assets/logo-dark.png#gh-dark-mode-only"><img src=".github/assets/logo-dark.png" alt="LocalATS" width="400"></a>

### See how your résumé matches the job, line by line.

Private · Local · Instant

<a href="https://app.localats.com/"><img src=".github/assets/open-app.png" alt="Open the app" height="48"></a>&nbsp;
<a href="https://huggingface.co/cognical/localats-v1-32m-tech-en"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/assets/view-model-dark.png"><img src=".github/assets/view-model-light.png" alt="See the browser model on Hugging Face" height="48"></picture></a>

[![npm](https://img.shields.io/npm/v/@cognical/localats?label=npm&color=4248e2)](https://www.npmjs.com/package/@cognical/localats)
[![PyPI](https://img.shields.io/pypi/v/localats?label=PyPI&color=4248e2)](https://pypi.org/project/localats/)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache_2.0-4248e2)](LICENSE)

[Website](https://localats.com/) · [Quick start](#quick-start) · [Use it with your AI assistant](#use-it-with-your-ai-assistant) · [Use it in your code](#use-it-in-your-code) · [Privacy](#privacy)

</div>

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/report-dark.webp">
  <img src=".github/assets/report-light.webp" alt="A résumé and a job description side by side with their match report: 90%, strong match, 18 of 20 points">
</picture>
</p>

LocalATS is a fully local résumé checker. Give it a résumé and a job description, and it goes through the job one requirement at a time, looking for the lines in the résumé that back it up.

You get a score, the evidence behind it, and a short list of what's missing. The model is 46 MB and runs on an ordinary laptop, so there's no account, no API key and nothing to upload.

## How it works

1. **It reads the job.** Each requirement is pulled out and marked as required or preferred.
2. **It looks for evidence.** Our own model reads the résumé for lines that support each requirement, even when the wording is different.
3. **It shows its work.** Every supported requirement points back to the résumé, so you can check the result yourself.

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/evidence-dark.webp">
  <img src=".github/assets/evidence-light.webp" alt="An open requirement about RAG pipelines, with the supporting line highlighted in the résumé">
</picture>
</p>

Here the job asks for hybrid RAG experience. LocalATS found it on line 18, and also noticed that Pinecone never comes up.

## A model made for this job

LocalATS doesn't borrow a general-purpose chatbot. It runs on our own custom model, developed by Cognical Labs exclusively for LocalATS, to do one thing well: read a résumé against a job and find the evidence.

- **Focused.** It's built for résumés and job descriptions, starting with tech roles in English.
- **Small.** 32 million parameters in a 46 MB file, light enough to run in a browser tab.
- **Yours to run.** It works on your own device, with no GPU and no cloud service behind it.

Hugging Face hosts the [32M browser model](https://huggingface.co/cognical/localats-v1-32m-tech-en) under Apache 2.0 and the [1B self-hosted server model](https://huggingface.co/cognical/localats-v1-1b-tech-en) under CC BY-NC 4.0, with separate commercial licensing for the 1B model. See the [benchmarks](https://localats.com/benchmarks/) for the results and tested configurations.

The [model manifest](https://models.localats.com/localats-v1-32m-tech-en/model_manifest.json) identifies the released browser weights and tokenizer. The quick start below installs the model pack for local use.

<p>
<a href="https://huggingface.co/cognical/localats-v1-32m-tech-en"><img src=".github/assets/meet-model.png" alt="Meet the browser model on Hugging Face" height="48"></a>&nbsp;
<a href="https://huggingface.co/cognical"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/assets/cognical-labs-dark.png"><img src=".github/assets/cognical-labs-light.png" alt="More from Cognical Labs on Hugging Face" height="48"></picture></a>
</p>

## Pick your way in

| | What it's for | Get it |
|---|---|---|
| **Browser app** | Check a résumé right now, with nothing to install | [app.localats.com](https://app.localats.com/) |
| **Command line** | Check a résumé, or a whole folder, from your terminal | [`@cognical/localats-mcp`](packages/mcp-server/README.md) |
| **MCP server** | Let Claude, Cursor, VS Code or Codex run the check for you | [`@cognical/localats-mcp`](packages/mcp-server/README.md) |
| **TypeScript SDK** | Build it into a Node or browser app | [`@cognical/localats`](https://www.npmjs.com/package/@cognical/localats) |
| **Python SDK** | Use it in scripts, notebooks and pipelines | [`localats`](packages/sdk-py/README.md) |
| **Agent skill** | Teach a coding agent to use LocalATS carefully | [`SKILL.md`](skills/localats/SKILL.md) |

## Quick start

### In your browser

Open **[app.localats.com](https://app.localats.com/)**, add your résumé and the job description, and press **Run local audit**. The model downloads the first time, then your browser does the rest. Your documents never leave the tab.

### In your terminal

You'll need [Node.js](https://nodejs.org/) 22.13 or newer.

```sh
npm install -g @cognical/localats-mcp

# Download the model once (about 50 MB with its tokenizer)
localats model install localats-v1-32m-tech-en

# Check a résumé against a job
localats audit resume.pdf job.txt --allow-dir .
```

```text
Strong Match (90%).
```

After the model download, checks work offline. A few more things to try:

```sh
# The full report, with the résumé lines behind each result
localats audit resume.pdf job.txt --allow-dir . --allow-document-text --include-quotes --json

# A folder of résumés against one job
localats triage ./resumes job.txt --allow-dir . --top-k 5 --json
```

`--allow-dir` is the folder LocalATS may read. It won't open files anywhere else.

## Use it with your AI assistant

Install the package and model as above, then add this to your assistant's MCP settings:

```json
{
  "mcpServers": {
    "localats": {
      "command": "localats-mcp",
      "args": ["--allow-dir", "/path/to/your/resumes"]
    }
  }
}
```

Then just ask: *"How well does my résumé match this job, and what am I missing?"*

Your assistant gets four read-only tools: `audit_resume`, `batch_triage`, `extract_document` and `model_status`. The [MCP guide](packages/mcp-server/README.md) covers VS Code, Codex and other setups.

> [!NOTE]
> LocalATS runs on your machine, but your assistant may not. If it uses a cloud model, the results it receives can go there too. Résumé text and filenames stay out of those results unless you turn on `--allow-document-text`.

## Use it in your code

### TypeScript

```sh
npm install @cognical/localats onnxruntime-node@1.22.0
```

```ts
import { readFile } from "node:fs/promises";
import { createLocalATS } from "@cognical/localats";

const localats = await createLocalATS({
  runtime: "node",
  model: { baseUrl: "https://models.localats.com/localats-v1-32m-tech-en" },
});

const report = await localats.audit({
  resume: await readFile("resume.txt", "utf8"),
  jobDescription: await readFile("job.txt", "utf8"),
  evaluationDate: "2026-12-23", // used to work out years of experience
});

console.log(report.score.matchScore, report.score.verdict); // 90 Strong Match

for (const { label, text, evidenceSpans } of report.findings) {
  console.log(label, text, evidenceSpans[0]?.quote ?? "");
}

await localats.dispose();
```

### Python

You'll need Python 3.10 or newer. This uses the model you downloaded in the [quick start](#quick-start).

```sh
pip install "localats[onnx]"
```

```python
from pathlib import Path
from localats import LocalATS

model = Path.home() / ".cache/localats/models/localats-v1-32m-tech-en/1.1.0"
localats = LocalATS.from_onnx(model)

report = localats.audit(
    resume=Path("resume.txt").read_text(encoding="utf-8"),
    job_description=Path("job.txt").read_text(encoding="utf-8"),
    evaluation_date="2026-12-23",  # used to work out years of experience
)

print(report.score.match_score, report.score.verdict)  # 90 Strong Match
localats.dispose()
```

There's a command for Python too, and it finds the same model by itself:

```sh
localats-py audit resume.txt job.txt
```

## Privacy

Your résumé is nobody's business but yours.

- **Nothing is uploaded.** Reading, matching and scoring all happen on your device.
- **One download.** The model comes from `models.localats.com`, and it's verified before use.
- **You choose the folders.** The command line and MCP server open only what you allow, up to 25 MB per file.
- **Quiet by default.** Terminal results leave out résumé text and filenames unless you ask for them.

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/phone-dark.webp">
  <img src=".github/assets/phone-light.webp" width="360" alt="The LocalATS match report and an open requirement on a phone, with 0 bytes uploaded shown below">
</picture>
</p>

## Good to know

- **It's made for tech roles, in English.** Other fields and languages aren't supported yet.
- **The browser app is tested in Chrome.** Safari and Firefox haven't been fully tested yet.
- **The score is a guide.** It tells you how much of the job the résumé backs up. It doesn't know what an employer's own system will say.
- **A person should make the call.** Please don't use a score on its own to hire or reject anyone.

## Work on LocalATS

```sh
git clone https://github.com/cognical-si/localats.git
cd localats
npm ci
npm run build
npm run check
npm test
PYTHONPATH=packages/sdk-py python3 -m unittest discover -s packages/sdk-py/conformance_tests
```

To run the browser app at `http://localhost:4322/`:

```sh
npm run dev:browser
```

| Folder | What's inside |
|---|---|
| [`apps/browser`](apps/browser) | The app at app.localats.com |
| [`packages/sdk-ts`](packages/sdk-ts) | TypeScript SDK |
| [`packages/sdk-py`](packages/sdk-py) | Python SDK and `localats-py` |
| [`packages/mcp-server`](packages/mcp-server) | MCP server and the `localats` command |
| [`packages/spec`](packages/spec) | Shared schemas and test fixtures |
| [`skills/localats`](skills/localats) | Agent skill |

Found a bug or have an idea? [Open an issue](https://github.com/cognical-si/localats/issues). Please leave real résumés out of it.

For questions or private feedback, email [hello@localats.com](mailto:hello@localats.com).

## License

The code is open source under [Apache 2.0](LICENSE). The LocalATS name and logo are covered by the [trademark policy](TRADEMARK.md).
