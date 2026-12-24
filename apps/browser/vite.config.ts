import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin, type ViteDevServer } from "vite";

const resolvePackage = createRequire(import.meta.url);
const runtime = dirname(resolvePackage.resolve("onnxruntime-web"));
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const localModelDir = process.env.LOCALATS_DEV_MODEL_DIR ? resolve(process.env.LOCALATS_DEV_MODEL_DIR) : "";
const hasLocalModelDir = Boolean(localModelDir && existsSync(localModelDir));

const headers = Object.fromEntries(
  readFileSync(new URL("./public/_headers", import.meta.url), "utf8")
    .split("\n\n")[0]
    .split("\n")
    .slice(1)
    .filter((line) => line.includes(": "))
    .map((line) => [line.slice(0, line.indexOf(": ")).trim(), line.slice(line.indexOf(": ") + 2)]),
);

const serveLocalAssets: Plugin = {
  name: "localats-local-assets",
  configureServer(server) {
    // Preview the page-not-found game for app routes during development.
    server.middlewares.use((req, _res, next) => {
      const path = req.url?.split("?")[0] ?? "/";
      const page = req.headers.accept?.includes("text/html");
      if (page && path !== "/" && !path.startsWith("/@") && !path.includes(".")) req.url = "/404.html";
      next();
    });
    server.middlewares.use("/runtime/1.22.0", (req, res, next) => {
      const name = req.url?.split("?")[0].slice(1);
      if (!name || !/^ort-wasm-simd-threaded(?:\.jsep)?\.(?:mjs|wasm)$/.test(name)) return next();
      res.setHeader("Content-Type", name.endsWith(".wasm") ? "application/wasm" : "text/javascript");
      res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
      res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
      res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
      createReadStream(join(runtime, name)).pipe(res);
    });
    server.middlewares.use("/sw.js", (_req, res) => {
      res.setHeader("Content-Type", "text/javascript");
      res.setHeader("Cache-Control", "no-cache");
      res.end(`self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil((async () => {
  await self.clients.claim();
  await self.registration.unregister();
  for (const name of await caches.keys()) if (name.startsWith("localats-shell-")) await caches.delete(name);
})()));`);
    });
    mountModel(server);
  },
  configurePreviewServer: mountModel,
};

function mountModel(server: { middlewares: ViteDevServer["middlewares"] }) {
  if (!hasLocalModelDir) return;
  server.middlewares.use("/model", (req, res, next) => {
    const name = req.url?.split("?")[0].slice(1);
    if (!name || !/^(?:model_manifest\.json|tokenizer\.json|localats-v1-32m-tech-en\.onnx)$/.test(name)) return next();
    const file = join(localModelDir, name);
    const size = statSync(file, { throwIfNoEntry: false })?.size;
    if (!size) return next();
    res.setHeader("Content-Type", name.endsWith(".onnx") ? "application/octet-stream" : "application/json");
    res.setHeader("Content-Length", size);
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    createReadStream(file).pipe(res);
  });
}

const csp = headers["Content-Security-Policy"];
const modelHost = "https://models.localats.com";
export default defineConfig(({ command, isPreview }) => {
  // The model host only lets the production app fetch the pack, so a browser on a local dev server is refused (CORS).
  // The dev server fetches it for the page through its own origin instead; the SDK still checks every byte against
  // the pinned SHA-256. Builds keep the published URL.
  const proxied = command === "serve" && !isPreview && !process.env.VITE_LOCALATS_MODEL_BASE_URL && !hasLocalModelDir;
  const modelBase = process.env.VITE_LOCALATS_MODEL_BASE_URL || (hasLocalModelDir || proxied ? "/model" : "");
  return {
    envDir: false,
    define: {
      "import.meta.env.VITE_LOCALATS_MODEL_BASE_URL": JSON.stringify(modelBase),
    },
    plugins: [serveLocalAssets],
    optimizeDeps: {
      exclude: ["@cognical/localats"],
    },
    resolve: {
      dedupe: ["pdfjs-dist", "onnxruntime-web"],
      conditions: ["module", "browser", "development|production", "onnxruntime-web-use-extern-wasm"],
    },
    server: {
      fs: { allow: [repoRoot] },
      headers: { ...headers, "Content-Security-Policy": csp.replace("style-src 'self'", "style-src 'self' 'unsafe-inline'") },
      proxy: proxied ? {
        "/model": { target: modelHost, changeOrigin: true, rewrite: (path) => path.replace(/^\/model/, "/localats-v1-32m-tech-en") },
      } : undefined,
    },
    preview: { headers },
    worker: { format: "es" },
    build: {
      target: "es2023",
      rollupOptions: {
        input: ["index.html", "404.html"].map((page) => fileURLToPath(new URL(page, import.meta.url))),
        output: {
          onlyExplicitManualChunks: true,
          manualChunks(id) {
            if (/\/src\/(?:agent\/webmcp|engine\/audit-controller)\.ts$/.test(id)) return "webmcp";
            if (/localats\/dist\/catalog\/(?:model-router\.js|router-data\.json)$/.test(id)) return "sdk-router";
          },
        },
      },
    },
  };
});
