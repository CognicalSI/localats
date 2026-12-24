import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { createRequire } from "node:module";
import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const shareImage = "social-preview.png";
const shareImageSource = new URL(`../../../.github/assets/${shareImage}`, import.meta.url);
await cp(shareImageSource, join(dist, shareImage));
const runtime = dirname(require.resolve("onnxruntime-web"));
const ortVersion = "1.22.0";
const runtimeTarget = join(dist, "runtime", ortVersion);
await mkdir(runtimeTarget, { recursive: true });
for (const file of await readdir(runtime)) {
  if (file === "ort-wasm-simd-threaded.mjs") await cp(join(runtime, file), join(runtimeTarget, file));
  if (file === "ort-wasm-simd-threaded.wasm") {
    const compressed = gzipSync(await readFile(join(runtime, file)), { level: 9 });
    await writeFile(join(runtimeTarget, `${file}.gz`), compressed);
  }
}
const licenses = join(dist, "licenses");
await mkdir(licenses, { recursive: true });
const sdkEntry = import.meta.resolve("@cognical/localats");
await cp(new URL("../LICENSE", sdkEntry), join(licenses, "LocalATS-SDK.txt"));
const fflate = createRequire(sdkEntry).resolve("fflate");
await cp(join(dirname(fflate), "..", "LICENSE"), join(licenses, "fflate.txt"));

// The two app origins are the only functional HTTPS URLs. Other literals
// are scoped to upstream notices, feature tests, and runtime diagnostics.
const origins = new Set(["https://models.localats.com", "https://localats.com"]);
const allowedUrls = new Set(["https://github.com/cognical-si/localats"]);
const documentUrls = new Map([
  ["index.html", new Set([
    "https://app.localats.com/",
    `https://app.localats.com/${shareImage}`,
    "https://cognical.si/",
  ])],
  [".well-known/security.txt", new Set(["https://app.localats.com/.well-known/security.txt"])],
  ["humans.txt", new Set(["https://app.localats.com/", "https://cognical.si/"])],
]);
const pdfCoreJs = new Set([
  "https://a",
  "https://a#б",
  "https://a/c%20d?a=1&c=3",
  "https://a@b",
  "https://foo.bar",
  "https://github.com/zloirock/core-js",
  "https://github.com/zloirock/core-js/blob/v3.51.0/LICENSE",
  "https://x",
  "https://тест"
]);
// Citations embedded in the ORT WASM diagnostics and operator descriptions.
const wasmReferences = new Set([
  "https://docs.nvidia.com/cuda/cublas/index.html#cublasLtOrder_t",
  "https://ieeexplore.ieee.org/document/1163711",
  "https://arxiv.org/abs/1502.03167.",
  "https://docs.scipy.org/doc/numpy/reference/generated/numpy.where.html",
]);
const licenseUrls = {
  "licenses/Inter.txt": [
    "https://github.com/rsms/inter"
  ],
  "licenses/ONNX-Runtime-ThirdParty.txt": [
    "https://dawn.googlesource.com/dawn",
    "https://developers.google.com/open-source/cla/corporate",
    "https://developers.google.com/open-source/cla/individual",
    "https://github.com/Dao-AILab/flash-attention",
    "https://github.com/ROCmSoftwarePlatform/composable_kernel",
    "https://github.com/Tencent/rapidjson",
    "https://github.com/aappleby/smhasher",
    "https://github.com/abseil/abseil-cpp",
    "https://github.com/apple/coremltools",
    "https://github.com/boostorg/boost",
    "https://github.com/curl",
    "https://github.com/dmlc/dlpack",
    "https://github.com/emscripten-core/emsdk",
    "https://github.com/facebook/react-native",
    "https://github.com/google/sentencepiece",
    "https://github.com/intel/neural-compressor",
    "https://github.com/intel/neural-speed",
    "https://github.com/libb64/libb64",
    "https://github.com/mestevens/gtest-ios-framework",
    "https://github.com/microsoft/mimalloc",
    "https://github.com/mpi4py/mpi4py/",
    "https://github.com/openssl/openssl",
    "https://github.com/openucx/ucx",
    "https://github.com/pytorch/cpuinfo",
    "https://github.com/tensorflow/tfjs",
    "https://github.com/triton-inference-server",
    "https://gitlab.arm.com/kleidi/kleidiai",
    "https://sourceforge.net/projects/pthreads4w",
    "https://www.apache.org/licenses/",
    "https://www.apache.org/licenses/LICENSE-2.0"
  ]
};

function checkUrls(path, buffer) {
  const contents = path.endsWith(".gz") ? gunzipSync(buffer) : buffer;
  for (const match of contents.toString("utf8").matchAll(/https:\/\/[^\x00-\x20"'`<>\\)\]}]*/gi)) {
    const value = match[0].replace(/;$/, "");
    const url = URL.canParse(value) ? new URL(value) : undefined;
    if (url && !url.username && !url.password && origins.has(url.origin)) continue;
    if (allowedUrls.has(value)) continue;
    if (documentUrls.get(path)?.has(value)) continue;
    if (/^assets\/pdf(?:\.worker\.min)?-[\w-]+\.js$/.test(path) && pdfCoreJs.has(value)) continue;
    if (/^assets\/ort\.(?:webgpu|wasm)\.min-[\w-]+\.js$/.test(path) &&
        value === "https://web.dev/cross-origin-isolation-guide/") continue;
    if (/^runtime\/1\.22\.0\/ort-wasm-simd-threaded(?:\.jsep)?\.wasm\.gz$/.test(path) && wasmReferences.has(value)) continue;
    if (Object.hasOwn(licenseUrls, path) && licenseUrls[path].includes(value)) continue;
    throw new Error(`Unapproved HTTPS URL in ${path}: ${value}`);
  }
}

// Serve the same game as a shareable page and cache that successful response for offline play.
await mkdir(join(dist, "play"), { recursive: true });
await cp(join(dist, "404.html"), join(dist, "play", "index.html"));

const paths = (await readdir(dist, { recursive: true, withFileTypes: true }))
  .filter((item) => item.isFile() && !["_headers", "sw.js", "404.html", shareImage, "security.txt", "humans.txt"].includes(item.name))
  .map((item) => join(item.parentPath, item.name).slice(dist.length))
  .sort();
const template = await readFile(new URL("./sw.js", import.meta.url), "utf8");
const hash = createHash("sha256").update(template);
for (const path of paths) hash.update(path).update(await readFile(join(dist, path)));
const build = hash.digest("hex").slice(0, 16);
const urls = paths.map((path) => `/${path.replace(/(^|\/)index\.html$/, "$1")}`);
const source = template.replace("__SHELL_VERSION__", `localats-shell-${build}`)
  .replace("__ASSET_LIST__", JSON.stringify(urls));
await writeFile(join(dist, "sw.js"), source);
let bytes = 0;
for (const file of await readdir(dist, { recursive: true, withFileTypes: true })) {
  if (!file.isFile()) continue;
  const filename = join(file.parentPath, file.name);
  const buffer = await readFile(filename);
  checkUrls(filename.slice(dist.length), buffer);
  bytes += buffer.byteLength;
}
if (bytes >= 25_000_000) throw new Error(`Offline checker exceeds its 25 MB budget: ${bytes} bytes`);
console.log(`Offline checker: ${bytes.toLocaleString("en-US")} bytes`);
