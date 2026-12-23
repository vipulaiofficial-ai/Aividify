import type { AdBrief, SceneDraft } from "./model";

const WORDS_PER_SECOND = 2.5;
const clean = (s: string) => s.replace(/\s+/g, " ").trim();
export const sentences = (s: string) => clean(s).match(/[^.!?।]+[.!?।]+["'”’)]*|[^.!?।]+$/g)?.map(clean).filter(Boolean) ?? [];
const HEADING = /^(?:#+\s*)?(?:scene\s*\d*|int\.|ext\.|int\/ext\.)\s*[:.\-–]?\s*/i;

/** Built-in splitter: follows headings and paragraphs, and cuts long passages at sentence ends. */
export function splitStory(script: string, sceneSeconds = 5, maxScenes = 20): SceneDraft[] {
  const target = Math.max(sceneSeconds * WORDS_PER_SECOND, 12);
  const scenes: { title: string; text: string }[] = [];
  let heading = "";
  for (const block of script.replace(/\r/g, "").split(/\n\s*\n/)) {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    if (!lines.length) continue;
    if (HEADING.test(lines[0])) heading = clean(lines.shift()!.replace(/^#+\s*/, "")).slice(0, 80);
    let buffer = "";
    for (const sentence of sentences(lines.join(" "))) {
      const next = clean(`${buffer} ${sentence}`);
      if (buffer && next.split(" ").length > target * 1.5) {
        scenes.push({ title: heading, text: buffer });
        heading = "";
        buffer = sentence;
      } else buffer = next;
    }
    if (buffer) {
      scenes.push({ title: heading, text: buffer });
      heading = "";
    }
  }
  return scenes.slice(0, maxScenes).map(({ title, text }, i) => ({
    title: title || `Scene ${i + 1}`, narration: text.slice(0, 1500), prompt: text.slice(0, 3000), duration: sceneSeconds,
  }));
}

/** Built-in ad concepts: an editable three-shot structure for each kind of ad. */
export function adScenes(brief: AdBrief, sceneSeconds = 5): SceneDraft[] {
  const p = clean(brief.product);
  const about = clean(brief.description).replace(/[.\s]+$/, "");
  const tone = clean(brief.tone) || "confident";
  const who = clean(brief.audience) || "the customer";
  const cta = clean(brief.callToAction);
  const shots: Record<AdBrief["type"], [string, string][]> = {
    showcase: [
      ["Reveal", `${p} emerges from shadow on a clean surface as light sweeps across it, macro detail on materials and edges, ${tone} mood`],
      ["Detail", `Slow orbit around ${p}, showing what makes it special: ${about}`],
      ["In use", `${p} being used by ${who} in a real setting, natural smile of satisfaction, ${tone} mood`],
      ["Hero shot", `${p} centered as the hero, uncluttered background with empty space for text`],
    ],
    brand: [
      ["Opening", `An everyday moment in the life of ${who}, quiet and honest, ${tone} mood`],
      ["Turn", `The moment ${p} enters the story: ${about}`],
      ["Feeling", `${who} visibly changed by the experience, wide shot, light opening up, ${tone} mood`],
      ["Closing", `${p} in a simple, iconic composition with empty space for a logo and text`],
    ],
    social: [
      ["Hook", `Fast, surprising close-up of ${p} filling the frame, bold color, instant energy, ${tone} mood`],
      ["Payoff", `${who} trying ${p} and reacting: ${about}`],
      ["Call to action", `${p} held toward the camera, bright background with empty space for text`],
    ],
  };
  const list = shots[brief.type];
  return list.map(([title, prompt], i) => ({ title, prompt, narration: i === list.length - 1 ? cta : "", duration: sceneSeconds }));
}
