import { createHash, createHmac, sign } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { adminDb } from "@/lib/supabase/admin";
import { cancelJob, runWorker } from "@/lib/jobs/worker";
import { createGeneration, listJobs, type GenerationInput } from "@/lib/jobs/service";
import { getAdapter } from "@/lib/providers";
import { ENGINE_KEY, falKeys, GOOD_KEY, replicateSecret, startMockProvider } from "../support/mock-provider";
import { account, connectProviders, createUser } from "../support/users";

const db = adminDb();
let mock: Awaited<ReturnType<typeof startMockProvider>>;
beforeAll(async () => {
  await db.from("generation_jobs").delete().neq("id", crypto.randomUUID());
  mock = await startMockProvider();
  await connectProviders();
});
afterAll(async () => {
  await connectProviders(false);
  await mock.close();
});
beforeEach(() => {
  mock.state.behavior = "ok";
  mock.state.submissions.length = 0;
});

const request = (over: Partial<GenerationInput> = {}): GenerationInput => ({
  workflow: "text", mode: "text_to_video", modelId: "wan-2.5", prompt: "A paper boat in the rain", presets: {},
  settings: { aspect: "16:9", resolution: 720, duration: 5 }, count: 1, idempotencyKey: crypto.randomUUID(), ...over,
});
const get = async (id: string) => (await db.from("generation_jobs").select("*").eq("id", id).single()).data!;
/** Skips the waiting time between steps, then runs the worker. */
async function step(id: string, times = 1) {
  for (let i = 0; i < times; i++) {
    await db.from("generation_jobs").update({ next_run_at: new Date(0).toISOString() }).eq("id", id);
    await runWorker({ jobId: id });
  }
  return get(id);
}

describe("generation lifecycle", () => {
  for (const [modelId, resolution] of [["aividify-1", 720], ["wan-2.5", 720], ["wan-2.7", 720], ["runway-gen4.5", 720]] as const) {
    it(`runs ${modelId} from request to stored video, charging once`, async () => {
      const user = await createUser({ plan: "creator", credits: 500 });
      const start = await account(user.id);
      const [job] = await createGeneration(user.id, request({ modelId, settings: { aspect: "16:9", resolution, duration: 5 } }));
      expect(await account(user.id)).toEqual({ balance: start.balance, held: job.credits_cost });

      let now = await step(job.id);
      expect(now.status).toBe("processing");
      expect(now.credit_state).toBe("charged");
      expect(await account(user.id)).toEqual({ balance: start.balance - job.credits_cost, held: 0 });

      now = await step(job.id, 2);
      expect(now.status).toBe("succeeded");
      const [view] = await listJobs(user.id, { ids: [job.id] });
      expect(view.video).toMatchObject({ width: 640, height: 360, saved: false });
      expect(view.video!.duration).toBeCloseTo(4, 0);
      expect((await db.storage.from("videos").list(user.id)).data).toHaveLength(1);
      expect(await account(user.id)).toEqual({ balance: start.balance - job.credits_cost, held: 0 });
    });
  }

  it("retries a busy provider without charging twice", async () => {
    mock.state.behavior = "busy_once";
    const user = await createUser();
    const [job] = await createGeneration(user.id, request());
    const first = await step(job.id);
    expect([first.status, first.attempts, first.credit_state]).toEqual(["queued", 1, "held"]);
    expect((await step(job.id)).status).toBe("processing");
    expect(await account(user.id)).toEqual({ balance: 0, held: 0 });
  });

  it("never charges a request the provider rejects, and does not repeat an unclear failure", async () => {
    for (const behavior of ["reject", "down"] as const) {
      mock.state.behavior = behavior;
      mock.state.submissions.length = 0;
      const user = await createUser();
      const [job] = await createGeneration(user.id, request());
      const done = await step(job.id, 2);
      expect([done.status, done.credit_state]).toEqual(["failed", "released"]);
      expect(mock.state.submissions).toHaveLength(1);
      expect(await account(user.id)).toEqual({ balance: 50, held: 0 });
      expect((await db.from("credit_transactions").select("id").eq("job_id", job.id)).data).toHaveLength(0);
    }
  });

  it("refunds a generation that fails after it was charged", async () => {
    mock.state.behavior = "fail";
    const user = await createUser();
    const [job] = await createGeneration(user.id, request());
    const done = await step(job.id, 3);
    expect([done.status, done.credit_state]).toEqual(["failed", "refunded"]);
    expect(await account(user.id)).toEqual({ balance: 50, held: 0 });
    const { data } = await db.from("credit_transactions").select("type, amount").eq("job_id", job.id).order("id");
    expect(data).toEqual([{ type: "charge", amount: -50 }, { type: "refund", amount: 50 }]);
    expect((await db.from("api_errors").select("stage").eq("job_id", job.id)).data).toEqual([{ stage: "generate" }]);
  });

  it("follows the admin's refund rule for safety rejections", async () => {
    mock.state.behavior = "unsafe";
    await db.from("platform_settings").update({ value: false }).eq("key", "refund_content_rejections");
    const user = await createUser();
    const [job] = await createGeneration(user.id, request());
    const done = await step(job.id, 3);
    await db.from("platform_settings").update({ value: true }).eq("key", "refund_content_rejections");
    expect([done.error_code, done.credit_state]).toEqual(["content_rejected", "charged"]);
  });

  it("refuses a file that is not a video, then refunds after the last try", async () => {
    mock.state.behavior = "corrupt";
    const user = await createUser();
    const [job] = await createGeneration(user.id, request());
    expect((await step(job.id, 3)).status).toBe("finalizing");
    const done = await step(job.id, 4);
    expect([done.status, done.error_code, done.credit_state]).toEqual(["failed", "store_failed", "refunded"]);
    expect((await db.from("videos").select("id").eq("job_id", job.id)).data).toHaveLength(0);
  });

  it("times out and refunds", async () => {
    mock.state.behavior = "never";
    const user = await createUser();
    const [job] = await createGeneration(user.id, request());
    await step(job.id, 2);
    await db.from("generation_jobs").update({ accepted_at: new Date(Date.now() - 2 * 3600_000).toISOString() }).eq("id", job.id);
    expect((await step(job.id)).error_code).toBe("timeout");
    expect((await account(user.id)).balance).toBe(50);
  });

  it("does not resend a job whose worker died while submitting", async () => {
    const user = await createUser();
    const [job] = await createGeneration(user.id, request());
    await db.from("generation_jobs").update({ status: "submitting", locked_until: new Date(0).toISOString() }).eq("id", job.id);
    const done = await step(job.id);
    expect([done.error_code, done.credit_state]).toEqual(["submission_unknown", "released"]);
    expect(mock.state.submissions).toHaveLength(0);
  });

  it("lets only one of many workers take a job", async () => {
    const user = await createUser();
    const [job] = await createGeneration(user.id, request());
    await Promise.all(Array.from({ length: 8 }, () => runWorker({ jobId: job.id })));
    expect(mock.state.submissions).toHaveLength(1);
    expect(await account(user.id)).toEqual({ balance: 0, held: 0 });
  });
});

describe("cancel", () => {
  it("is free before sending, refunded while queued at the provider, and private to the owner", async () => {
    const user = await createUser({ plan: "creator", credits: 200 });
    const other = await createUser();
    const [a] = await createGeneration(user.id, request());
    expect(await cancelJob(a.id, other.id)).toBe("busy");
    expect(await cancelJob(a.id, user.id)).toBe("canceled");
    expect((await get(a.id)).credit_state).toBe("released");
    const [b] = await createGeneration(user.id, request());
    await step(b.id);
    expect(await cancelJob(b.id, user.id)).toBe("canceled");
    expect((await get(b.id)).credit_state).toBe("refunded");
    const [c] = await createGeneration(user.id, request());
    await step(c.id, 2);
    mock.state.behavior = "never";
    expect(await cancelJob(c.id, user.id)).toBe("canceled");
    expect((await get(c.id)).credit_state).toBe("charged");
  });
});

describe("limits", () => {
  const refuse = (id: string, over: Partial<GenerationInput>, code: string) => expect(createGeneration(id, request(over))).rejects.toMatchObject({ code });

  it("enforces the plan", async () => {
    const user = await createUser({ credits: 5000 });
    await refuse(user.id, { modelId: "wan-2.7" }, "PLAN_MODEL");
    await refuse(user.id, { settings: { aspect: "16:9", resolution: 1080, duration: 5 } }, "PLAN_RESOLUTION");
    await refuse(user.id, { settings: { aspect: "16:9", resolution: 720, duration: 10 } }, "PLAN_DURATION");
    await refuse(user.id, { count: 2 }, "PLAN_CONCURRENCY");
    await refuse(user.id, { settings: { aspect: "4:5", resolution: 720, duration: 5 } }, "UNSUPPORTED_SETTING");
    await refuse(user.id, { mode: "image_to_video" }, "MODE_UNSUPPORTED");
    await db.from("profiles").update({ suspended: true }).eq("id", user.id);
    await refuse(user.id, {}, "ACCOUNT_SUSPENDED");
  });

  it("cannot overspend, even with simultaneous requests", async () => {
    const user = await createUser({ plan: "creator" }); // 50 credits, each request costs 50
    const results = await Promise.allSettled(Array.from({ length: 4 }, () => createGeneration(user.id, request())));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await account(user.id)).toEqual({ balance: 50, held: 50 });
  });

  it("treats a repeated click as one request, and gives extra outputs their own seeds", async () => {
    const user = await createUser({ plan: "creator", credits: 500 });
    const input = request({ count: 2, settings: { aspect: "16:9", resolution: 720, duration: 5, seed: 7 } });
    const [first, second] = [await createGeneration(user.id, input), await createGeneration(user.id, input)];
    expect(second.map((j) => j.id)).toEqual(first.map((j) => j.id));
    expect(first.map((j) => (j.params as { settings: { seed: number } }).settings.seed)).toEqual([7, 8]);
    expect((await account(user.id)).held).toBe(100);
  });

  it("says a model is unavailable when no key is connected", async () => {
    await connectProviders(false);
    const user = await createUser();
    await refuse(user.id, {}, "MODEL_UNAVAILABLE");
    await connectProviders();
  });

  it("won't use another user's file", async () => {
    const [owner, thief] = [await createUser(), await createUser()];
    const { data } = await db.from("assets").insert({ user_id: owner.id, kind: "image", status: "ready", name: "a.png", path: `${owner.id}/a.png`, mime: "image/png", size_bytes: 10 }).select("id").single();
    await refuse(thief.id, { modelId: "runway-gen4-turbo", mode: "image_to_video", inputAssetId: data!.id }, "MISSING_FILE");
  });
});

describe("our own engine", () => {
  const engine = getAdapter("aividify")!;
  it("sends the settings the engine expects", async () => {
    const user = await createUser();
    const [job] = await createGeneration(user.id, request({ modelId: "aividify-1", settings: { aspect: "9:16", resolution: 480, duration: 3, seed: 7 } }));
    await step(job.id);
    expect(mock.state.submissions).toEqual([{
      path: "/aividify/v1/text-to-video",
      body: { prompt: "A paper boat in the rain.", seed: 7, duration: 3, aspect_ratio: "9:16", resolution: "480p" },
    }]);
  });
  it("sends a prompt for each shot of a long video, and keeps it off the free plan", async () => {
    const long = { modelId: "aividify-1", settings: { aspect: "9:16", resolution: 480, duration: 50 } } as const;
    const free = await createUser({ credits: 500 });
    await expect(createGeneration(free.id, request(long))).rejects.toMatchObject({ code: "PLAN_DURATION" });
    const user = await createUser({ plan: "creator", credits: 500 });
    const [job] = await createGeneration(user.id, request(long));
    expect(job.credits_cost).toBe(100);
    await step(job.id);
    expect(mock.state.submissions[0].body.shots).toHaveLength(10);
    expect(mock.state.submissions[0].body.duration).toBe(50);
  });
  it("refunds a cancel only while the job waits for a GPU", async () => {
    const user = await createUser({ plan: "creator", credits: 200 });
    for (const [polls, credit] of [[1, "refunded"], [3, "charged"]] as const) {
      mock.state.behavior = "never";
      const [job] = await createGeneration(user.id, request({ modelId: "aividify-1" }));
      await step(job.id, polls);
      expect(await cancelJob(job.id, user.id)).toBe("canceled");
      expect((await get(job.id)).credit_state).toBe(credit);
    }
  });
  it("checks the key, and refuses one without a safe address", async () => {
    await expect(engine.checkKey(ENGINE_KEY)).resolves.toBeUndefined();
    await expect(engine.checkKey(`${ENGINE_KEY}x`)).rejects.toMatchObject({ code: "auth" });
    for (const key of [GOOD_KEY, "https://engine.example", "http://engine.example#secret", "https://engine.example#"]) {
      await expect(engine.checkKey(key), key).rejects.toMatchObject({ code: "key_format" });
    }
  });
});

describe("webhook signatures", () => {
  const now = () => String(Math.floor(Date.now() / 1000));
  it("accepts only fresh, untouched fal calls", async () => {
    const body = '{"status":"OK"}';
    const make = (timestamp: string) => {
      const message = ["r1", "u1", timestamp, createHash("sha256").update(body).digest("hex")].join("\n");
      return new Headers({ "x-fal-webhook-request-id": "r1", "x-fal-webhook-user-id": "u1", "x-fal-webhook-timestamp": timestamp, "x-fal-webhook-signature": sign(null, Buffer.from(message), falKeys.privateKey).toString("hex") });
    };
    const verify = getAdapter("fal")!.verifyWebhook!;
    expect(await verify(null, make(now()), body)).toBe("r1");
    expect(await verify(null, make(now()), body + " ")).toBeNull();
    expect(await verify(null, make("1000"), body)).toBeNull();
    expect(await verify(null, new Headers(), body)).toBeNull();
  });
  it("accepts only correctly signed Replicate calls", async () => {
    const t = now();
    const signature = createHmac("sha256", Buffer.from(replicateSecret, "base64")).update(`m1.${t}.{}`).digest("base64");
    const headers = (s: string) => new Headers({ "webhook-id": "m1", "webhook-timestamp": t, "webhook-signature": `v1,${s}` });
    const verify = getAdapter("replicate")!.verifyWebhook!;
    expect(await verify(GOOD_KEY, headers(signature), "{}")).toBe("m1");
    expect(await verify(GOOD_KEY, headers("bm90IHJpZ2h0"), "{}")).toBeNull();
  });
});
