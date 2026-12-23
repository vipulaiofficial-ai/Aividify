import { z } from "zod";

/** Shapes stored in ai_models. Shared by the browser, the API and the admin editor. */
export const MODES = ["text_to_video", "image_to_video", "video_to_video", "character"] as const;
export const ASPECTS = ["9:16", "16:9", "1:1", "4:5"] as const;
export const RESOLUTIONS = [480, 720, 1080, 2160] as const;

const aspect = z.enum(ASPECTS);
const resolution = z.union(RESOLUTIONS.map((r) => z.literal(r)));

export const capabilitiesSchema = z.strictObject({
  /** Missing means the output length follows the source video. */
  durations: z
    .union([
      z.strictObject({ min: z.number().int().positive(), max: z.number().int().positive() }),
      z.strictObject({ values: z.array(z.number().int().positive()).min(1) }),
    ])
    .optional(),
  /** Used when the user has not picked a length. */
  default_duration: z.number().int().positive().optional(),
  /** Longer videos are joined from shots of this many seconds, each with its own prompt. */
  shot_seconds: z.number().int().positive().optional(),
  /** Per mode. Missing means the output follows the input's shape. */
  aspect_ratios: z.partialRecord(z.enum(MODES), z.array(aspect).min(1)).optional(),
  resolutions: z.array(resolution).min(1),
  negative_prompt: z.boolean().optional(),
  seed: z.boolean().optional(),
  audio: z.boolean().optional(),
  creativity: z.boolean().optional(),
  motion: z.boolean().optional(),
  source_seconds: z.strictObject({ min: z.number(), max: z.number() }).optional(),
  minimum_seconds: z.number().optional(),
  /** 0 means the model takes no prompt. */
  prompt_max: z.number().int().min(0),
});
export type Capabilities = z.infer<typeof capabilitiesSchema>;

const scalar = z.union([z.string(), z.number(), z.boolean()]);
const range = z.strictObject({ field: z.string(), from: z.number(), to: z.number(), integer: z.boolean().optional() });

/** Says how our neutral settings become a provider's JSON body, so most new models need no code. */
export const requestMapSchema = z.strictObject({
  endpoints: z.partialRecord(z.enum(MODES), z.string().regex(/^[\w./-]+$/)),
  fields: z.partialRecord(z.enum(["prompt", "shots", "negative_prompt", "seed", "image", "video", "audio"]), z.string()),
  duration: z.strictObject({ field: z.string(), format: z.enum(["string", "number", "seconds"]) }).optional(),
  aspect: z.strictObject({ field: z.string(), values: z.record(z.string(), z.string()).optional() }).optional(),
  resolution: z.strictObject({ field: z.string(), values: z.record(z.string(), z.string()).optional() }).optional(),
  creativity: range.optional(),
  motion: range.optional(),
  static: z.record(z.string(), scalar).optional(),
});
export type RequestMap = z.infer<typeof requestMapSchema>;

export const creditsSchema = z.partialRecord(z.enum(RESOLUTIONS.map(String)), z.number().positive().max(10000));
export type CreditsPerSecond = Record<string, number>;

export interface ModelView {
  id: string;
  name: string;
  description: string;
  provider: string;
  modes: (typeof MODES)[number][];
  capabilities: Capabilities;
  credits: CreditsPerSecond;
  available: boolean;
  /** Why the model cannot be used, in words for the user. */
  reason: string | null;
}
