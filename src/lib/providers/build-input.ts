import type { RequestMap } from "@/lib/generation/schema";
import type { GenerationRequest } from "./types";

/** Writes "a.b" as { a: { b } }. */
function put(target: Record<string, unknown>, path: string, value: unknown) {
  const keys = path.split(".");
  const last = keys.pop()!;
  let node = target;
  for (const key of keys) node = (node[key] ??= {}) as Record<string, unknown>;
  node[last] = value;
}

const scale = (range: NonNullable<RequestMap["motion"]>, value: number) => {
  const scaled = range.from + (range.to - range.from) * Math.min(Math.max(value, 0), 1);
  return range.integer ? Math.round(scaled) : Math.round(scaled * 100) / 100;
};

/** Translates neutral settings into the JSON body one provider model expects. */
export function buildInput({ map, prompt, settings: s, shots, imageUrl, videoUrl }: Omit<GenerationRequest, "mode" | "webhookUrl">) {
  const input: Record<string, unknown> = {};
  for (const [path, value] of Object.entries(map.static ?? {})) put(input, path, value);
  const field = (name: keyof RequestMap["fields"], value: unknown) => {
    const path = map.fields[name];
    if (path && value !== undefined && value !== "") put(input, path, value);
  };
  field("prompt", prompt);
  field("shots", shots);
  field("negative_prompt", s.negativePrompt);
  field("seed", s.seed);
  field("audio", s.audio);
  field("image", imageUrl);
  field("video", videoUrl);
  if (map.duration && s.duration) {
    const { format } = map.duration;
    put(input, map.duration.field, format === "number" ? s.duration : format === "seconds" ? `${s.duration}s` : String(s.duration));
  }
  if (map.aspect && s.aspect) put(input, map.aspect.field, map.aspect.values?.[s.aspect] ?? s.aspect);
  if (map.resolution) put(input, map.resolution.field, map.resolution.values?.[s.resolution] ?? s.resolution);
  if (map.creativity && s.creativity !== undefined) put(input, map.creativity.field, scale(map.creativity, s.creativity));
  if (map.motion && s.motion !== undefined) put(input, map.motion.field, scale(map.motion, s.motion));
  return input;
}

export function endpointFor(request: Pick<GenerationRequest, "map" | "mode">) {
  const endpoint = request.map.endpoints[request.mode];
  if (!endpoint) throw new Error(`No endpoint configured for ${request.mode}`);
  return endpoint;
}
