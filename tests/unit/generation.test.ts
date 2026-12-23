import { describe, expect, it } from "vitest";
import { buildInput } from "@/lib/providers/build-input";
import { capabilitiesSchema, requestMapSchema, type Capabilities, type ModelView } from "@/lib/generation/schema";
import { durationOptions, fitSettings, quote, settingsProblem } from "@/lib/generation/settings";
import { composePrompt } from "@/lib/generation/options";
import { planShots } from "@/lib/generation/shots";
import { adminDb } from "@/lib/supabase/admin";

const { data } = await adminDb().from("ai_models").select("*");
const models = Object.fromEntries(data!.map((m) => [m.id, m]));
const input = (id: string, settings: object, extra: object = {}) =>
  buildInput({ map: models[id].request_map, prompt: "a fox", settings: settings as never, ...extra });

describe("seeded catalogue", () => {
  it("has valid capabilities, request maps and prices", () => {
    expect(data!.length).toBeGreaterThan(10);
    for (const m of data!) {
      const caps = capabilitiesSchema.parse(m.capabilities);
      const map = requestMapSchema.parse(m.request_map);
      for (const mode of m.modes) expect(map.endpoints[mode as "character"], `${m.id} ${mode}`).toBeTruthy();
      for (const r of caps.resolutions) expect(m.credits_per_second[r], `${m.id} ${r}`).toBeGreaterThan(0);
      if (caps.negative_prompt) expect(map.fields.negative_prompt).toBeTruthy();
      if (caps.seed) expect(map.fields.seed).toBeTruthy();
      if (caps.audio) expect(map.fields.audio).toBeTruthy();
      if (caps.creativity) expect(map.creativity).toBeTruthy();
      if (caps.motion) expect(map.motion).toBeTruthy();
    }
  });
});

describe("provider request bodies", () => {
  it("formats Veo durations and 4K", () => {
    expect(input("veo-3.1", { aspect: "9:16", resolution: 2160, duration: 8, audio: false, seed: 0 })).toEqual({
      prompt: "a fox", aspect_ratio: "9:16", resolution: "4k", duration: "8s", generate_audio: false, seed: 0,
    });
  });
  it("inverts creativity into Kling's cfg_scale", () => {
    expect(input("kling-2.5-turbo", { aspect: "1:1", resolution: 1080, duration: 5, creativity: 0.75 })).toMatchObject({ cfg_scale: 0.25, duration: "5" });
  });
  it("turns an aspect ratio into Runway pixels", () => {
    expect(input("runway-gen4.5", { aspect: "9:16", resolution: 720, duration: 6 })).toEqual({ model: "gen4.5", promptText: "a fox", ratio: "720:1280", duration: 6 });
  });
  it("nests Act-Two inputs", () => {
    expect(input("runway-act-two", { aspect: "16:9", resolution: 720, motion: 1 }, { prompt: "", imageUrl: "https://i", videoUrl: "https://v" })).toEqual({
      model: "act_two", character: { type: "image", uri: "https://i" }, reference: { type: "video", uri: "https://v" }, bodyControl: true, ratio: "1280:720", expressionIntensity: 5,
    });
  });
});

describe("settings", () => {
  const caps: Capabilities = { durations: { values: [4, 6, 8] }, aspect_ratios: { text_to_video: ["16:9"] }, resolutions: [720, 1080], prompt_max: 100 };
  it("rejects what a model does not support", () => {
    const ok = { aspect: "16:9", resolution: 720, duration: 6 } as const;
    expect(settingsProblem(caps, "text_to_video", ok)).toBeNull();
    expect(settingsProblem(caps, "text_to_video", { ...ok, duration: 5 })).toMatch(/duration/);
    expect(settingsProblem(caps, "text_to_video", { ...ok, aspect: "4:5" })).toMatch(/4:5/);
    expect(settingsProblem(caps, "text_to_video", { ...ok, seed: 1 })).toMatch(/seed/);
    expect(settingsProblem(caps, "text_to_video", { ...ok, resolution: 2160 })).toMatch(/2160/);
  });
  it("fits earlier choices to a new model and plan", () => {
    const model = { capabilities: caps } as ModelView;
    expect(fitSettings(model, "text_to_video", { aspect: "9:16", duration: 7, resolution: 1080, seed: 4 }, { max_duration: 6, max_resolution: 720 }))
      .toMatchObject({ aspect: "16:9", duration: 6, resolution: 720, seed: undefined });
    expect(durationOptions(caps, 6)).toEqual([4, 6]);
  });
  it("quotes by the second, rounding a source video up", () => {
    expect(quote(caps, { "720": 12 }, { resolution: 720, duration: 5 })).toBe(60);
    expect(quote({ resolutions: [720], prompt_max: 1, minimum_seconds: 2 }, { "720": 28 }, { resolution: 720 }, 1)).toBe(56);
    expect(quote({ resolutions: [720], prompt_max: 1 }, { "720": 28 }, { resolution: 720 }, 4.4)).toBe(140);
    expect(quote(caps, {}, { resolution: 720, duration: 5 })).toBeNull();
  });
  it("adds presets to the prompt", () => {
    expect(composePrompt({ prompt: "A fox runs.", camera: "orbit", light: "neon" })).toBe("A fox runs. Camera orbits around the subject. Neon lighting with colored reflections.");
    expect(composePrompt({ prompt: "" })).toBe("");
  });
});

describe("long videos", () => {
  const caps = { shot_seconds: 5, prompt_max: 2000 };
  it("leaves single shots alone", () => {
    expect(planShots("A boat.", {}, caps, 5)).toBeUndefined();
    expect(planShots("A boat.", {}, { prompt_max: 2000 }, 50)).toBeUndefined();
  });
  it("gives every shot its part of the story, in order, with the characters and presets", () => {
    const story = Array.from({ length: 10 }, (_, i) => `Mira does thing ${i}.`).join(" ");
    const shots = planShots(`${story}\nCharacters: Mira is a tall sailor in a red coat.`, { shot: "low_angle" }, caps, 50)!;
    expect(shots).toHaveLength(10);
    shots.forEach((s, i) => {
      expect(s).toContain(`thing ${i}.`);
      expect(s).toContain("red coat");
      expect(s).toContain("ow-angle hero shot");
    });
  });
  it("shares out a longer story without losing a sentence, and stretches a short one", () => {
    const long = planShots(Array.from({ length: 25 }, (_, i) => `Beat ${i}!`).join(" "), {}, caps, 60)!;
    expect(long).toHaveLength(12);
    expect(long.join(" ").match(/Beat \d+!/g)).toHaveLength(25);
    const short = planShots("एक राजा जंगल में चलता है। उसे शेर मिलता है।", {}, caps, 50)!;
    expect(short.slice(0, 5).every((s) => s.includes("राजा"))).toBe(true);
    expect(short.slice(5).every((s) => s.includes("शेर"))).toBe(true);
    expect(new Set(short).size).toBe(10);
    expect(planShots("Characters: a red fox", {}, caps, 50)![0]).toBe("a red fox.");
  });
});
