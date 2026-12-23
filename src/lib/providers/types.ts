import type { RequestMap } from "@/lib/generation/schema";
import type { Settings } from "@/lib/generation/settings";
import type { Mode } from "@/lib/types";

export interface GenerationRequest {
  mode: Mode;
  map: RequestMap;
  prompt: string;
  settings: Settings;
  /** One prompt per shot, for models that join shots into a long video. */
  shots?: string[];
  /** Short-lived signed links to the user's private files. */
  imageUrl?: string;
  videoUrl?: string;
  /** Set only when this app has a public https address. */
  webhookUrl?: string;
}

export interface Submission {
  requestId: string;
  /** Anything the adapter needs later to look the request up. */
  state: Record<string, unknown>;
}

export type ProviderStatus =
  | { state: "running"; progress?: number; queuePosition?: number }
  | { state: "succeeded"; outputUrl: string }
  | { state: "failed"; code: string; message: string; contentRejected: boolean }
  | { state: "canceled" };

export interface RequestRef {
  requestId: string;
  state: Record<string, unknown>;
}

/** Add a provider by implementing this interface and listing it in ./index.ts. */
export interface ProviderAdapter {
  id: string;
  /** API origins, also trusted as download origins for finished videos. */
  origins: string[];
  submit(key: string, request: GenerationRequest): Promise<Submission>;
  status(key: string, ref: RequestRef): Promise<ProviderStatus>;
  /** Resolves true when the provider had not started, so the user can be refunded. */
  cancel(key: string, ref: RequestRef): Promise<boolean>;
  /** Throws a ProviderError when the key does not work. */
  checkKey(key: string): Promise<void>;
  /** Missing when the provider has no webhooks; those jobs are polled. */
  verifyWebhook?(key: string | null, headers: Headers, rawBody: string): Promise<string | null>;
}

export class ProviderError extends Error {
  constructor(
    public code: string,
    message: string,
    public options: { status?: number; retryable?: boolean; contentRejected?: boolean } = {},
  ) {
    super(message);
  }
}
