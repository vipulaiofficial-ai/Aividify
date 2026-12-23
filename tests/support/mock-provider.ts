/**
 * TEST ONLY. A local HTTP server that answers like fal, Replicate, Runway and our own engine, so the real adapters
 * can be exercised without keys. It is never imported by the app.
 */
import { createServer, type Server } from "node:http";
import { generateKeyPairSync } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const MOCK_PORT = 4555;
export const GOOD_KEY = "test-key-good";
/** Our own engine's key carries its address. */
export const ENGINE_KEY = `http://127.0.0.1:${MOCK_PORT}/aividify#${GOOD_KEY}`;
export const falKeys = generateKeyPairSync("ed25519");
export const replicateSecret = Buffer.from("replicate-signing-secret").toString("base64");

export type Behavior = "ok" | "busy_once" | "reject" | "unsafe" | "fail" | "never" | "corrupt" | "down";

export function testClip() {
  const file = join(tmpdir(), "aividify-test-clip.mp4");
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=24:d=4", "-f", "lavfi", "-i", "sine=440:d=4",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", "-movflags", "+faststart", file]);
  return readFileSync(file);
}

export function startMockProvider(port = MOCK_PORT) {
  const clip = testClip();
  const state = { behavior: "ok" as Behavior, polls: 2, submissions: [] as { path: string; body: Record<string, unknown> }[], requests: new Map<string, { polls: number; canceled: boolean }>() };
  let counter = 0;

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url!, `http://127.0.0.1:${port}`);
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    const send = (status: number, data: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };
    const [, provider, ...rest] = url.pathname.split("/");
    if (provider === "control") {
      Object.assign(state, body);
      return send(200, { behavior: state.behavior });
    }
    if (url.pathname.endsWith("/file.mp4")) {
      const data = state.behavior === "corrupt" ? Buffer.from("this is not a video") : clip;
      res.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": data.length });
      return res.end(data);
    }
    if (rest[0] === "jwks") return send(200, { keys: [{ x: falKeys.publicKey.export({ format: "jwk" }).x }] });
    if (!req.headers.authorization?.endsWith(GOOD_KEY)) return send(401, { detail: "Invalid token" });

    const output = `http://127.0.0.1:${port}/file.mp4`;
    const id = url.pathname.match(/req-\d+/)?.[0];
    const request = id ? state.requests.get(id) : undefined;
    const isStatus = req.method === "GET" && id && !(provider === "fal" && !url.pathname.endsWith("/status"));
    if (isStatus && request) request.polls++;
    const done = Boolean(request && state.behavior !== "never" && request.polls >= state.polls);
    const failed = state.behavior === "fail" || state.behavior === "unsafe";
    const reason = state.behavior === "unsafe" ? "Blocked by content_policy_violation" : "GPU crashed";

    if (req.method === "POST" && !url.pathname.endsWith("/cancel")) {
      state.submissions.push({ path: url.pathname, body });
      if (state.behavior === "down") return send(500, { detail: "exploded" });
      if (state.behavior === "busy_once") {
        state.behavior = "ok";
        return send(429, { detail: "Too many requests" });
      }
      if (state.behavior === "reject") return send(422, { detail: [{ msg: "duration is not valid" }] });
      const newId = `req-${++counter}`;
      state.requests.set(newId, { polls: 0, canceled: false });
      return send(200, provider === "aividify" ? { id: newId } : provider === "fal" ? { request_id: newId } : { id: newId, status: "starting" });
    }
    if (req.method === "PUT" || req.method === "DELETE" || url.pathname.endsWith("/cancel")) {
      if (request) request.canceled = true;
      if (provider === "aividify") return send(200, { id, state: request && request.polls < 2 ? "queued" : "running" });
      return send(200, {});
    }
    if (url.pathname.endsWith("/health") || url.pathname.endsWith("/account") || url.pathname.endsWith("/organization")) return send(200, {});
    if (url.pathname.endsWith("/webhooks/default/secret")) return send(200, { key: `whsec_${replicateSecret}` });
    if (!request) return send(404, { detail: "Request not found" });
    if (provider === "aividify") {
      if (!done) return send(200, { id, state: request.polls < 2 ? "queued" : "running", progress: 0.4 });
      return send(200, failed ? { id, state: "failed", code: "engine_error", message: reason } : { id, state: "succeeded", video: "/file.mp4" });
    }
    if (provider === "fal") {
      if (!url.pathname.endsWith("/status")) return send(200, { video: { url: output } });
      if (!done) return send(200, { status: request.polls < 2 ? "IN_QUEUE" : "IN_PROGRESS", queue_position: 1 });
      return send(200, { status: "COMPLETED", ...(failed ? { error: reason, error_type: "internal_error" } : {}) });
    }
    if (provider === "replicate") {
      return send(200, { id, status: !done ? "processing" : failed ? "failed" : "succeeded", output: done && !failed ? output : null, error: failed && done ? reason : null });
    }
    return send(200, { id, status: !done ? "RUNNING" : failed ? "FAILED" : "SUCCEEDED", progress: 0.4, output: done ? [output] : undefined, failure: reason, failureCode: "INTERNAL" });
  });
  return new Promise<{ state: typeof state; close: () => Promise<void> }>((resolve) => {
    server.listen(port, "127.0.0.1", () => resolve({ state, close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }) }));
  });
}

// `npx tsx tests/support/mock-provider.ts` serves the browser tests.
if (process.argv[1]?.endsWith("mock-provider.ts")) startMockProvider().then(() => console.log(`Mock providers on ${MOCK_PORT}`));
