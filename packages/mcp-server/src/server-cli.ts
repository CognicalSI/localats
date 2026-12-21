#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { parseConfig } from "./config.js";
import { createLocalAtsServer } from "./server.js";
import type { LocalAtsService } from "./service.js";

async function main() {
  const operator = await parseConfig(process.argv.slice(2));
  let service: Promise<LocalAtsService> | undefined;
  const server = createLocalAtsServer(() => service ??= import("./service.js")
    .then(({ LocalAtsService }) => new LocalAtsService(operator)));
  const transport = new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: 2 * 1024 * 1024 });
  let closing = false;
  const close = () => {
    if (closing) return;
    closing = true;
    void Promise.allSettled([server.close(), service?.then((active) => active.dispose())]);
  };

  server.server.onclose = close;
  process.once("SIGINT", close);
  process.once("SIGTERM", close);
  process.stdin.once("end", close);
  try {
    await server.connect(transport);
  } catch (error) {
    close();
    throw error;
  }
}

void main().catch(() => {
  process.stderr.write("LocalATS MCP startup failed. Check operator configuration.\n");
  process.exitCode = 1;
});
