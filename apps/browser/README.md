# LocalATS Browser Checker (`app.localats.com`)

The offline-first browser application for LocalATS, built with Vite, vanilla TypeScript, and `@cognical/localats` (Apache-2.0).

Résumés and job descriptions stay inside the browser tab. Audits run locally via ONNX Runtime WebAssembly inside a dedicated Web Worker, protected by a strict Content Security Policy (`_headers`) and a build-time URL allowlist check (`scripts/finalize.mjs`).

## Run locally

From the repository root:

```sh
npm ci
npm run build -w packages/sdk-ts
npm run dev:browser
```

The dev server starts at `http://localhost:4322/`.

### Serving a local model pack during development

By default, the app downloads the verified `localats-v1-32m-tech-en` model pack on demand from `https://models.localats.com` (or `VITE_LOCALATS_MODEL_BASE_URL`). To serve a local pack directory during development without network fetches:

```sh
LOCALATS_DEV_MODEL_DIR=/path/to/localats-v1-32m-tech-en npm run dev:browser
```

The directory must contain `localats-v1-32m-tech-en.onnx`, `tokenizer.json`, and `model_manifest.json`.

## Build, typecheck, and test

```sh
npm run check -w apps/browser
npm run test -w apps/browser
npm run build -w apps/browser
```

`npm run build -w apps/browser` builds the static bundle into `apps/browser/dist/`, packages the pinned ONNX Runtime WASM binary and third-party license notices, generates the offline service worker (`sw.js`), verifies that no unapproved external HTTPS URLs appear anywhere in the build output, and enforces the 25 MB offline shell size budget.

## Deploy to Cloudflare Pages

Deploy `apps/browser/dist/` directly to any static host that honors `_headers` (such as Cloudflare Pages):

- **Build command:** `npm run build -w packages/sdk-ts && npm run build -w apps/browser`
- **Build output directory:** `apps/browser/dist`
- **Root directory:** repository root (`/`)

Required response headers (`public/_headers`):
- `Cross-Origin-Opener-Policy: same-origin`
- `Cross-Origin-Embedder-Policy: require-corp`
- `Cross-Origin-Resource-Policy: same-origin`
- Strict `Content-Security-Policy`

## License and branding

Source code is licensed under [Apache-2.0](../../LICENSE). Product names and logos remain reserved under [TRADEMARK.md](../../TRADEMARK.md).
