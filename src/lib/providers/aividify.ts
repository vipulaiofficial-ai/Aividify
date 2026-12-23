import "server-only";
import { buildInput, endpointFor } from "./build-input";
import { callProvider } from "./http";
import { ProviderError, type ProviderAdapter } from "./types";

// Our own engine, see engine/ and docs/ENGINE.md. No webhooks: these jobs are polled.

/** Lets the tests use a plain http engine on this computer. */
const LOCAL_ORIGIN = process.env.AIVIDIFY_ENGINE_LOCAL_ORIGIN;

/** The key holds the engine's address too, as "https://address#key", so connecting it takes one paste. */
function connect(connection: string) {
  const [address, secret] = connection.split("#");
  const url = URL.canParse(address) ? new URL(address) : null;
  if (!url || !secret || (url.protocol !== "https:" && url.origin !== LOCAL_ORIGIN)) {
    throw new ProviderError("key_format", "Paste the engine's address and key together, like https://address#key");
  }
  return { base: address.replace(/\/+$/, ""), headers: { Authorization: `Bearer ${secret}` } };
}

interface EngineJob {
  id: string;
  state: "queued" | "running" | "succeeded" | "failed" | "canceled";
  progress?: number;
  code?: string;
  message?: string;
  /** A signed path on the engine. */
  video?: string;
}

export const aividify: ProviderAdapter = {
  id: "aividify",
  origins: LOCAL_ORIGIN ? [LOCAL_ORIGIN] : [],

  async submit(key, request) {
    const { base, headers } = connect(key);
    const job = await callProvider<{ id: string }>(`${base}/v1/${endpointFor(request)}`, { method: "POST", headers, json: buildInput(request) });
    return { requestId: job.id, state: {} };
  },

  async status(key, { requestId }) {
    const { base, headers } = connect(key);
    const job = await callProvider<EngineJob>(`${base}/v1/jobs/${encodeURIComponent(requestId)}`, { method: "GET", headers });
    if (job.state === "canceled") return { state: "canceled" };
    if (job.state === "failed") {
      return { state: "failed", code: job.code ?? "engine_error", message: job.message ?? "The video engine could not finish this video.", contentRejected: false };
    }
    if (job.state !== "succeeded") return { state: "running", progress: job.progress };
    if (job.video) return { state: "succeeded", outputUrl: `${base}${job.video}` };
    return { state: "failed", code: "no_output", message: "The engine finished without returning a video.", contentRejected: false };
  },

  async cancel(key, { requestId }) {
    const { base, headers } = connect(key);
    const job = await callProvider<EngineJob>(`${base}/v1/jobs/${encodeURIComponent(requestId)}`, { method: "DELETE", headers });
    return job.state === "queued";
  },

  async checkKey(key) {
    const { base, headers } = connect(key);
    await callProvider(`${base}/v1/health`, { method: "GET", headers });
  },
};
