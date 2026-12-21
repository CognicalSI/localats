import { extractDocument } from "./ingest/index.js";
import { PackLoadError } from "./runtime/pack-store.js";
import { WorkerSession } from "./runtime/worker-session.js";
import type { Reply, Request } from "./runtime/onnx-worker.js";

const MAX_TEXT = 200_000;
const worker = self as unknown as DedicatedWorkerGlobalScope;
const controllers = new Map<number, AbortController>();
const session = new WorkerSession();

worker.onmessage = async ({ data }: MessageEvent<Request>) => {
  const { id, action } = data;
  if (action === "abort") {
    controllers.get(id)?.abort();
    return;
  }
  const controller = new AbortController();
  controllers.set(id, controller);
  const send = (message: Reply) => worker.postMessage(message);
  try {
    if (action === "create") {
      const result = await session.load(id, data.options, controller.signal,
        (loaded, total) => send({ id, progress: [loaded, total] }));
      send({ id, result });
    } else if (action === "extract") {
      const { prepared } = await extractDocument(data.input, undefined, controller.signal);
      if (prepared.text.length > MAX_TEXT) throw new Error("The extracted text is too long. Paste a shorter version.");
      send({ id, result: prepared });
    } else {
      send({ id, result: await session.audit(data.loadId, { ...data.input, signal: controller.signal }, data.identity) });
    }
  } catch (error) {
    send({ id, error: error instanceof Error ? error.message : String(error), name: error instanceof Error ? error.name : "Error",
      ...(error instanceof PackLoadError && { code: error.code }) });
  } finally {
    controllers.delete(id);
  }
};
