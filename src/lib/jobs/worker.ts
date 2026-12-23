import "server-only";
import { adminDb } from "@/lib/supabase/admin";
import { env } from "@/lib/env";
import { getAdapter, getProviderKey, logProviderError } from "@/lib/providers";
import { ProviderError, type ProviderAdapter } from "@/lib/providers/types";
import { signedUrl, storeRemoteVideo } from "@/lib/media/storage";
import { inspectMedia } from "@/lib/media/inspect";
import { planShots } from "@/lib/generation/shots";
import type { Settings } from "@/lib/generation/settings";
import type { Job } from "@/lib/types";

/**
 * One queue, many triggers. A minute-by-minute cron, a provider webhook, a new request and an
 * open browser tab all call the functions below. The database hands each due job to one caller.
 */
const MAX_SUBMIT_ATTEMPTS = 4;
const MAX_STORE_ATTEMPTS = 5;
const INPUT_LINK_SECONDS = 6 * 3600;

async function rpc(name: string, args: Record<string, unknown>) {
  const { data, error } = await adminDb().rpc(name, args);
  if (error) throw new Error(`${name}: ${error.message}`);
  return data;
}

export async function setting<T>(key: string, fallback: T): Promise<T> {
  const { data } = await adminDb().from("platform_settings").select("value").eq("key", key).maybeSingle();
  return data ? (data.value as T) : fallback;
}

const lock = (job: Job) => ({ p_job: job.id, p_token: job.lock_token });
const backoff = (attempt: number) => Math.min(10 * 2 ** attempt, 300);

const end = (job: Job, code: string, message: string, refund = true, status: "failed" | "canceled" = "failed") =>
  rpc("job_ended", { ...lock(job), p_status: status, p_code: code, p_message: message, p_refund: refund });

const reschedule = (job: Job, status: Job["status"], delay: number, extra: Record<string, unknown> = {}) =>
  rpc("job_reschedule", { ...lock(job), p_status: status, p_delay: delay, ...extra });

const report = (job: Job, stage: string, error: unknown) =>
  logProviderError({
    provider_id: job.provider_id, model_id: job.model_id, job_id: job.id, stage,
    code: error instanceof ProviderError ? error.code : "internal",
    message: error instanceof Error ? error.message : String(error),
    http_status: error instanceof ProviderError ? error.options.status : undefined,
  });

/** Users see the provider's reason for a rejected request, and a plain sentence for everything else. */
function userMessage(error: ProviderError) {
  if (error.options.contentRejected) return `The provider's safety system rejected this request: ${error.message}`;
  if (error.code === "rejected") return `The provider rejected this request: ${error.message}`;
  if (error.code === "auth" || error.code === "provider_balance") return "This model is unavailable because of a problem with our provider account. We've been notified.";
  return "The provider is having trouble right now. Please try again in a few minutes.";
}

async function assetUrl(id: string | null, userId: string) {
  if (!id) return undefined;
  const { data } = await adminDb().from("assets").select("path").eq("id", id).eq("user_id", userId).maybeSingle();
  if (!data) throw new ProviderError("input_missing", "The source file was deleted.");
  return signedUrl("assets", data.path, INPUT_LINK_SECONDS);
}

async function submit(job: Job, adapter: ProviderAdapter, key: string) {
  const { data: model } = await adminDb().from("ai_models").select("request_map, capabilities").eq("id", job.model_id).single();
  // For Act-Two style models the character image is the input and the performance video is the reference.
  const [input, reference] = await Promise.all([assetUrl(job.input_asset_id, job.user_id), assetUrl(job.reference_asset_id, job.user_id)]);
  const settings = job.params.settings as Settings;
  await rpc("job_submitting", lock(job));
  const submission = await adapter.submit(key, {
    mode: job.mode,
    map: model!.request_map,
    prompt: job.prompt,
    settings,
    shots: planShots(String(job.params.user_prompt ?? job.prompt), job.params.presets ?? {}, model!.capabilities, settings.duration),
    imageUrl: job.mode === "video_to_video" ? undefined : input,
    videoUrl: job.mode === "video_to_video" ? input : reference,
    webhookUrl: env.webhooksReachable && adapter.verifyWebhook ? `${env.appUrl}/api/webhooks/providers/${adapter.id}?job=${job.id}` : undefined,
  });
  await rpc("job_accepted", { ...lock(job), p_request_id: submission.requestId, p_state: submission.state, p_delay: 5 });
}

async function store(job: Job, adapter: ProviderAdapter, outputUrl: string) {
  const path = `${job.user_id}/${job.id}.mp4`;
  const { mime, size } = await storeRemoteVideo(outputUrl, path, adapter.origins);
  const info = await inspectMedia(await signedUrl("videos", path, 300));
  if (!info?.hasVideo) throw new Error("The provider returned a file that is not a playable video.");
  await rpc("job_succeeded", { ...lock(job), p_path: path, p_mime: mime, p_size: size, p_width: info.width, p_height: info.height, p_duration: info.duration });
}

async function finalize(job: Job, adapter: ProviderAdapter, outputUrl: string) {
  try {
    await store(job, adapter, outputUrl);
  } catch (error) {
    if ((error as Error).message.includes("JOB_LOCK_LOST")) throw error;
    await report(job, "store", error);
    // Coming from "processing", attempts counts other things, so the first failure starts at one.
    const attempts = job.status === "finalizing" ? job.attempts + 1 : 1;
    if (attempts >= MAX_STORE_ATTEMPTS) return end(job, "store_failed", "The video was created but could not be saved. Your credits were refunded.");
    await reschedule(job, "finalizing", backoff(attempts), { p_state: { ...job.provider_state, outputUrl }, p_count_attempt: true });
  }
}

async function poll(job: Job, adapter: ProviderAdapter, key: string) {
  const age = Date.now() - new Date(job.accepted_at ?? job.created_at).getTime();
  let status;
  try {
    status = await adapter.status(key, { requestId: job.provider_request_id!, state: job.provider_state });
  } catch (error) {
    await report(job, "status", error);
    status = null;
  }
  if (status?.state === "succeeded") return finalize(job, adapter, status.outputUrl);
  if (status?.state === "canceled") return end(job, "canceled", "The provider canceled this generation.", true, "canceled");
  if (status?.state === "failed") {
    await report(job, "generate", new ProviderError(status.code, status.message));
    const refund = !status.contentRejected || (await setting("refund_content_rejections", true));
    const message = status.contentRejected
      ? `The provider's safety system rejected this request: ${status.message}`
      : `The provider could not finish this video: ${status.message}`;
    return end(job, status.contentRejected ? "content_rejected" : status.code, message, refund);
  }
  if (age > (await setting("job_timeout_minutes", 60)) * 60_000) {
    return end(job, "timeout", "The provider took too long, so we stopped waiting. Your credits were refunded.");
  }
  const delay = !status ? 30 : age < 60_000 ? 5 : age < 300_000 ? 10 : 20;
  await reschedule(job, "processing", delay, {
    p_progress: status?.progress ?? null,
    p_state: { ...job.provider_state, queuePosition: status?.queuePosition ?? null },
  });
}

async function processJob(job: Job) {
  const adapter = getAdapter(job.provider_id);
  const key = adapter ? await getProviderKey(job.provider_id) : null;
  if (!adapter || !key) {
    return end(job, "provider_not_connected", "This model's provider isn't connected, so nothing was generated or charged.");
  }
  if (job.status === "submitting") {
    // A worker stopped between sending and recording. Sending again could bill twice, so stop here.
    await report(job, "submit", new ProviderError("submission_unknown", "Worker stopped while submitting. Check the provider dashboard for an orphaned request."));
    return end(job, "submission_unknown", "Something interrupted this request before it started. You were not charged.");
  }
  if (job.status === "processing") return poll(job, adapter, key);
  if (job.status === "finalizing") return finalize(job, adapter, String(job.provider_state.outputUrl));
  try {
    await submit(job, adapter, key);
  } catch (error) {
    await report(job, "submit", error);
    if (!(error instanceof ProviderError)) throw error;
    const attempt = job.attempts + 1;
    if (error.options.retryable && attempt < MAX_SUBMIT_ATTEMPTS) {
      return reschedule(job, "queued", backoff(attempt), { p_code: error.code, p_message: "The provider is busy. We'll try again shortly." });
    }
    await end(job, error.code, userMessage(error));
  }
}

/** Claims due jobs and moves each one step forward. */
export async function runWorker({ jobId, limit = 10 }: { jobId?: string; limit?: number } = {}) {
  const jobs = (await rpc("claim_generation_jobs", { p_limit: limit, p_job: jobId ?? null })) as Job[];
  const results = await Promise.allSettled(jobs.map(processJob));
  results.forEach((r, i) => {
    // The lock expires on its own, so a crashed step is picked up again.
    if (r.status === "rejected") console.error("[worker]", jobs[i].id, r.reason);
  });
  return jobs.length;
}

/** Housekeeping for the cron tick. */
export async function runMaintenance() {
  const db = adminDb();
  await rpc("refill_due_subscriptions", {});
  await rpc("cleanup_operational_data", {});
  const { data: stale } = await db.from("assets").select("id, path").eq("status", "pending").lt("created_at", new Date(Date.now() - 24 * 3600_000).toISOString()).limit(100);
  if (stale?.length) {
    await db.storage.from("assets").remove(stale.map((a) => a.path));
    await db.from("assets").delete().in("id", stale.map((a) => a.id));
  }
}

export async function cancelJob(jobId: string, userId: string): Promise<"canceled" | "busy" | "refused"> {
  const [job] = (await rpc("claim_job_for_cancel", { p_job: jobId, p_user: userId })) as Job[];
  if (!job) return "busy";
  if (job.status === "queued") {
    await end(job, "canceled", "Canceled before it was sent. You were not charged.", true, "canceled");
    return "canceled";
  }
  const adapter = getAdapter(job.provider_id);
  const key = adapter ? await getProviderKey(job.provider_id) : null;
  if (!adapter || !key) {
    await reschedule(job, "processing", 5);
    return "refused";
  }
  try {
    const refund = await adapter.cancel(key, { requestId: job.provider_request_id!, state: job.provider_state });
    await end(job, "canceled", refund ? "Canceled before the provider started. Your credits were refunded." : "Canceled after the provider had started, so credits were not refunded.", refund, "canceled");
    return "canceled";
  } catch (error) {
    await report(job, "cancel", error);
    await reschedule(job, "processing", 5);
    return "refused";
  }
}
