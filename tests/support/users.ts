import { createClient } from "@supabase/supabase-js";
import { adminDb } from "@/lib/supabase/admin";
import { encryptSecret } from "@/lib/crypto";
import { ENGINE_KEY, GOOD_KEY } from "./mock-provider";

export const PASSWORD = "Correct-horse-42";

export async function createUser(options: { plan?: string; credits?: number; admin?: boolean } = {}) {
  const db = adminDb();
  const email = `t-${crypto.randomUUID()}@example.com`;
  const { data, error } = await db.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true, user_metadata: { full_name: "Test User" } });
  if (error) throw error;
  const id = data.user.id;
  if (options.plan) await db.from("subscriptions").update({ plan_id: options.plan, source: "manual" }).eq("user_id", id);
  if (options.credits) await db.rpc("apply_credits", { p_user: id, p_type: "adjustment", p_amount: options.credits, p_description: "test", p_key: `test:${id}` });
  if (options.admin) await db.from("profiles").update({ role: "admin" }).eq("id", id);
  return { id, email };
}

export async function clientFor(email: string) {
  const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, { auth: { persistSession: false } });
  const { error } = await client.auth.signInWithPassword({ email, password: PASSWORD });
  if (error) throw error;
  return client;
}

export async function account(id: string) {
  const { data } = await adminDb().from("credit_accounts").select("balance, held").eq("user_id", id).single();
  return data!;
}

export async function connectProviders(connected = true) {
  for (const id of ["aividify", "fal", "replicate", "runway"]) {
    await adminDb().from("ai_providers").update({
      key_ciphertext: connected ? encryptSecret(id === "aividify" ? ENGINE_KEY : GOOD_KEY, `provider:${id}`) : null, key_last4: connected ? "good" : null, enabled: true,
    }).eq("id", id);
  }
}
