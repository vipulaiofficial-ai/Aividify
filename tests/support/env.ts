// The Supabase address and keys come from .env.local, which must point at a local `supabase start`.
import { loadEnvFile } from "node:process";
import { MOCK_PORT } from "./mock-provider";

loadEnvFile(".env.local");
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "")) throw new Error("Tests change data. Point .env.local at a local Supabase first.");

const mock = `http://127.0.0.1:${MOCK_PORT}`;
Object.assign(process.env, {
  ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  CRON_SECRET: "test-cron",
  APP_URL: "http://localhost:3100",
  STRIPE_SECRET_KEY: "sk_test_placeholder",
  STRIPE_WEBHOOK_SECRET: "whsec_test",
  FAL_BASE_URL: `${mock}/fal`,
  FAL_JWKS_URL: `${mock}/fal/jwks`,
  REPLICATE_BASE_URL: `${mock}/replicate`,
  AIVIDIFY_ENGINE_LOCAL_ORIGIN: mock,
  RUNWAY_BASE_URL: `${mock}/runway`,
});
