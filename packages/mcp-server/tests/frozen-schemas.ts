import { readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import { expect } from "vitest";

export const ajv = new Ajv2020({
  strictRequired: false, strictTypes: false, formats: { date: /^\d{4}-\d{2}-\d{2}$/ },
});
for (const name of ["audit-report-v1", "model-manifest-v1", "model-catalog-v1", "tool-audit-v1", "tool-triage-v1",
  "tool-extract-v1", "tool-error-v1", "tool-model-status-v1"]) {
  ajv.addSchema(JSON.parse(readFileSync(new URL(`../../spec/schema/${name}.schema.json`, import.meta.url), "utf8")));
}

export function expectSchema(value: unknown, name: string) {
  const schema = ajv.getSchema(`urn:localats:spec:${name}`)!;
  expect(schema(value), JSON.stringify(schema.errors)).toBe(true);
}
