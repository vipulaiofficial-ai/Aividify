import { sentences } from "@/lib/story/split";
import { composePrompt, type PromptParts } from "./options";
import type { Capabilities } from "./schema";

const LOOK = /^\s*(?:characters?|look|पात्र)\s*[:：]\s*(.+)$/i;
/** Keeps a sentence that fills several shots from looking frozen. */
const CONTINUE = ["", "the action continues", "the camera slowly moves closer", "seen from a slightly different angle", "the camera slowly pulls back"];

/**
 * Splits one prompt or story into a prompt for each shot of a long video, in order. Lines that start
 * with "Characters:" describe the look and are repeated in every shot. Undefined for a single shot.
 */
export function planShots(text: string, presets: Omit<PromptParts, "prompt">, caps: Pick<Capabilities, "shot_seconds" | "prompt_max">, duration?: number) {
  if (!caps.shot_seconds || !duration || duration <= caps.shot_seconds) return undefined;
  const count = Math.ceil(duration / caps.shot_seconds);
  const lines = text.split(/\r?\n/);
  const look = lines.map((l) => l.match(LOOK)?.[1]).filter(Boolean).join(" ").trim();
  const story = lines.filter((l) => !LOOK.test(l)).flatMap(sentences);
  const beats = story.length ? story : [look];

  let sameBeat = 0;
  let last = -1;
  return Array.from({ length: count }, (_, i) => {
    // With fewer sentences than shots a sentence spans several shots, otherwise shots share them out.
    const from = Math.floor((i * beats.length) / count);
    const to = Math.max(from + 1, Math.floor(((i + 1) * beats.length) / count));
    sameBeat = from === last ? sameBeat + 1 : 0;
    last = from;
    const variation = beats.length < count && !presets.camera ? CONTINUE[sameBeat % CONTINUE.length] : "";
    const beat = beats.slice(from, to).join(" ").replace(/[\s.]+$/, "");
    const prompt = [beat, variation && variation[0].toUpperCase() + variation.slice(1), story.length ? look : ""].filter(Boolean).join(". ");
    return composePrompt({ ...presets, prompt }).slice(0, caps.prompt_max);
  });
}
