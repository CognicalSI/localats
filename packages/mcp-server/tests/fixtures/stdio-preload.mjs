import { register } from "node:module";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const catalog = process.env.LOCALATS_TEST_CATALOG ? JSON.parse(process.env.LOCALATS_TEST_CATALOG) : undefined;
const downloadDirectory = process.env.LOCALATS_TEST_DOWNLOADS;
if (downloadDirectory) {
  const pack = catalog[0];
  const assets = new Map([pack.manifest.filename, "tokenizer.json"].map((name) =>
    [`https://models.example.test/packs/${pack.id}/${name}`, name]));
  globalThis.fetch = async (input, init) => {
    const name = assets.get(String(input));
    if (!name || init?.redirect !== "error" || init.credentials !== "omit") {
      throw new Error("Unexpected test download request");
    }
    return new Response(await readFile(join(downloadDirectory, name)));
  };
}

register("./stdio-hooks.mjs", import.meta.url, {
  data: {
    catalog,
    parserProbe: process.env.LOCALATS_TEST_PARSER_PROBE === "1",
  },
});
