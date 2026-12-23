import type { Capabilities, CreditsPerSecond, ModelView } from "./schema";
import type { AspectRatio, Mode, Resolution } from "@/lib/types";

/** Neutral settings, before a provider adapter translates them. */
export interface Settings {
  aspect?: AspectRatio;
  resolution: Resolution;
  duration?: number;
  negativePrompt?: string;
  seed?: number;
  audio?: boolean;
  creativity?: number; // 0 to 1
  motion?: number; // 0 to 1
}

export function durationOptions(caps: Capabilities, planMax = Infinity): number[] {
  if (!caps.durations) return [];
  const all =
    "values" in caps.durations
      ? caps.durations.values
      : Array.from({ length: caps.durations.max - caps.durations.min + 1 }, (_, i) => (caps.durations as { min: number }).min + i);
  return all.filter((d) => d <= planMax);
}

export const aspectOptions = (caps: Capabilities, mode: Mode) => caps.aspect_ratios?.[mode] ?? [];

/** Picks valid settings for a model, keeping the user's earlier choices where the model allows them. */
export function fitSettings(model: Pick<ModelView, "capabilities">, mode: Mode, wanted: Partial<Settings>, plan: { max_duration: number; max_resolution: number }): Settings {
  const caps = model.capabilities;
  const aspects = aspectOptions(caps, mode);
  const durations = durationOptions(caps, plan.max_duration);
  const resolutions = caps.resolutions.filter((r) => r <= plan.max_resolution);
  const nearest = (list: number[], value: number) =>
    list.reduce((best, v) => (Math.abs(v - value) < Math.abs(best - value) ? v : best), list[0]);
  return {
    aspect: aspects.length ? (wanted.aspect && aspects.includes(wanted.aspect) ? wanted.aspect : aspects[0]) : undefined,
    resolution: (resolutions.length ? nearest(resolutions, wanted.resolution ?? 720) : caps.resolutions[0]) as Resolution,
    duration: durations.length ? nearest(durations, wanted.duration ?? caps.default_duration ?? 5) : undefined,
    negativePrompt: caps.negative_prompt ? wanted.negativePrompt : undefined,
    seed: caps.seed ? wanted.seed : undefined,
    audio: caps.audio ? (wanted.audio ?? false) : undefined,
    creativity: caps.creativity ? (wanted.creativity ?? 0.5) : undefined,
    motion: caps.motion ? (wanted.motion ?? 0.5) : undefined,
  };
}

/** Returns a sentence for the first setting the model cannot honor, or null. The API uses it as the gate. */
export function settingsProblem(caps: Capabilities, mode: Mode, s: Settings, sourceSeconds?: number): string | null {
  const aspects = aspectOptions(caps, mode);
  if (s.aspect && !aspects.includes(s.aspect)) return `This model doesn't support the ${s.aspect} aspect ratio here.`;
  if (!s.aspect && aspects.length) return "Choose an aspect ratio.";
  if (!caps.resolutions.includes(s.resolution)) return `This model doesn't support ${s.resolution}p.`;
  if (caps.durations) {
    if (!s.duration || !durationOptions(caps).includes(s.duration)) return "This model doesn't support that duration.";
  } else if (s.duration !== undefined) return "This model sets the duration from your source video.";
  if (s.negativePrompt && !caps.negative_prompt) return "This model doesn't support negative prompts.";
  if (s.seed !== undefined && !caps.seed) return "This model doesn't support a seed.";
  if (s.audio !== undefined && !caps.audio) return "This model doesn't support audio.";
  if (s.creativity !== undefined && !caps.creativity) return "This model doesn't support creativity control.";
  if (s.motion !== undefined && !caps.motion) return "This model doesn't support motion strength.";
  if (caps.source_seconds) {
    if (!sourceSeconds) return "We couldn't read the length of your source video. Please upload it again.";
    const { min, max } = caps.source_seconds;
    // Containers often run a few frames past the nominal length.
    if (sourceSeconds < min - 0.1 || sourceSeconds > max + 0.1) return `This model needs a source video between ${min} and ${max} seconds.`;
  }
  return null;
}

/** Whole seconds we bill for. */
export function billedSeconds(caps: Capabilities, s: Pick<Settings, "duration">, sourceSeconds?: number) {
  const seconds = Math.ceil((s.duration ?? sourceSeconds ?? 0) - 0.1);
  return Math.max(seconds, caps.minimum_seconds ?? 1);
}

export function quote(caps: Capabilities, credits: CreditsPerSecond, s: Pick<Settings, "duration" | "resolution">, sourceSeconds?: number) {
  const rate = credits[String(s.resolution)];
  if (!rate) return null;
  return Math.ceil(rate * billedSeconds(caps, s, sourceSeconds));
}
