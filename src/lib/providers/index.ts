import "server-only";
import { adminDb } from "@/lib/supabase/admin";
import { decryptSecret } from "@/lib/crypto";
import { aividify } from "./aividify";
import { fal } from "./fal";
import { replicate } from "./replicate";
import { runway } from "./runway";
import type { ProviderAdapter } from "./types";

const adapters: Record<string, ProviderAdapter> = { aividify, fal, replicate, runway };

export const getAdapter = (providerId: string): ProviderAdapter | undefined => adapters[providerId];

/** Decrypts a provider key. Null when the admin has not added one. */
export async function getProviderKey(providerId: string): Promise<string | null> {
  const { data } = await adminDb().from("ai_providers").select("key_ciphertext").eq("id", providerId).maybeSingle();
  return data?.key_ciphertext ? decryptSecret(data.key_ciphertext, `provider:${providerId}`) : null;
}

export async function logProviderError(entry: {
  provider_id?: string; model_id?: string; job_id?: string; stage: string; code: string; message: string; http_status?: number;
}) {
  await adminDb().from("api_errors").insert({ ...entry, message: entry.message.slice(0, 1000) });
}
