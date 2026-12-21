let options;
export function initialize(config) { options = config; }

export function resolve(specifier, context, next) {
  if (["onnxruntime-node", "pdfjs-dist"].some((pkg) => specifier === pkg || specifier.startsWith(pkg + "/"))) {
    throw new Error("Native inference and PDF parsing must not load in the stdio parent.");
  }
  const cli = context.parentURL?.endsWith("/dist/localats-cli.js");
  if (options.catalog && cli && specifier === "./pack-store.js") {
    return { url: "localats-test:pack-store", shortCircuit: true };
  }
  if (options.catalog && specifier === "./service.js" && (cli || context.parentURL?.endsWith("/dist/server-cli.js"))) {
    return { url: "localats-test:service", shortCircuit: true };
  }
  return next(specifier, context);
}

export function load(url, context, next) {
  if (url === "localats-test:pack-store") {
    const store = new URL("../../dist/pack-store.js", import.meta.url);
    return { format: "module", shortCircuit: true, source: `
      import { ModelPackStore as Store } from ${JSON.stringify(store.href)};
      export class ModelPackStore extends Store {
        constructor(operator) {
          super(operator, { catalog: ${JSON.stringify(options.catalog)} });
        }
      }
    ` };
  }
  if (url !== "localats-test:service") return next(url, context);
  const service = new URL("../../dist/service.js", import.meta.url);
  const parser = new URL("../../dist/parser-supervisor.js", import.meta.url);
  const worker = new URL("./isolated-parser.mjs", import.meta.url);
  return { format: "module", shortCircuit: true, source: `
    import { LocalAtsService as Service } from ${JSON.stringify(service.href)};
    import { DocumentParserSupervisor } from ${JSON.stringify(parser.href)};
    export class LocalAtsService extends Service {
      constructor(operator) {
        super(operator, {
          catalog: ${JSON.stringify(options.catalog)},
          ${options.parserProbe ? `parser: new DocumentParserSupervisor({ worker: new URL(${JSON.stringify(worker.href)}) }),` : ""}
        });
      }
    }
  ` };
}
