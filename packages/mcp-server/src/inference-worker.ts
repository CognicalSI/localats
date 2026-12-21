import { isDeepStrictEqual } from "node:util";
import { LOCALATS_V1_EXECUTION_PROFILE } from "@cognical/localats/catalog";
import type { LocalATS, SessionIdentity } from "@cognical/localats";
import { serveChild } from "./child-process.js";
import { ToolError } from "./errors.js";
import { INFERENCE_LIMITS, validateOrtThreads, validateScoringInput } from "./inference-supervisor.js";
import type { InferenceReply, InferenceRequest } from "./inference-supervisor.js";
import { ModelPackStore } from "./pack-store.js";

class InferenceSession {
  private active?: { reader: LocalATS; identity?: SessionIdentity };

  async audit(request: InferenceRequest): Promise<InferenceReply> {
    validateScoringInput(request.input);
    validateOrtThreads(request.ortThreads);
    const store = new ModelPackStore({ ...request.config, offline: true }, { catalog: request.catalog });
    const expected = store.expectedIdentity(request.identity.modelId);
    if (!isDeepStrictEqual(expected, request.identity)) throw new ToolError("MODEL_INTEGRITY_FAILED");

    if (!this.active || !isDeepStrictEqual(this.active.identity, expected)) {
      await this.dispose();
      const { bytes, tokenizerBytes, manifest } = await store.loadVerifiedPack(expected.modelId);
      const { createNodeBackend } = await import("@cognical/localats/node");
      const { createLocalATS } = await import("@cognical/localats");
      const profile = LOCALATS_V1_EXECUTION_PROFILE;
      const backend = createNodeBackend({ bytes, tokenizerBytes, manifest }, undefined, {
        maxTokens: profile.maxTokens, windowMaxTokens: profile.windowMaxTokens,
        windowOverlapTokens: profile.windowOverlapTokens, intraOpNumThreads: request.ortThreads,
      });
      const reader = await createLocalATS({ backend, policy: profile.policy });
      this.active = { reader };
      try {
        const identity = backend.getSessionIdentity(profile.id);
        if (!isDeepStrictEqual(identity, expected)) throw new ToolError("MODEL_INTEGRITY_FAILED");
        this.active.identity = identity;
      } catch (error) {
        await this.dispose();
        throw error;
      }
    }
    return { identity: expected, report: await this.active.reader.audit(request.input) };
  }

  async dispose() {
    // Preserve the old owner until release succeeds. A failed release must not
    // let the process open a second native session.
    await this.active?.reader.dispose();
    this.active = undefined;
  }
}

const session = new InferenceSession();
serveChild(INFERENCE_LIMITS, (input) => session.audit(input as InferenceRequest), () => session.dispose());
