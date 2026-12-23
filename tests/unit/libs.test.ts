import { afterEach, describe, expect, it, vi } from "vitest";
import { decryptSecret, encryptSecret, safeEqual } from "@/lib/crypto";
import { env } from "@/lib/env";
import { matches, sniff } from "@/lib/media/rules";
import { assertPublicUrl } from "@/lib/media/storage";
import { adScenes, splitStory } from "@/lib/story/split";
import { scenePrompt } from "@/lib/story/model";
import { docDuration, emptyDoc, outputSize, parseCaptions, placeClips, splitClip, toSrt, type Clip } from "@/lib/editor/model";

describe("secrets", () => {
  it("round-trips, and fails when moved or changed", () => {
    const sealed = encryptSecret("sk-live", "provider:fal");
    expect(sealed).not.toContain("sk-live");
    expect(decryptSecret(sealed, "provider:fal")).toBe("sk-live");
    expect(() => decryptSecret(sealed, "provider:runway")).toThrow();
    expect(() => decryptSecret(sealed.slice(0, -4) + "AAA=", "provider:fal")).toThrow();
    expect(safeEqual("a", "a")).toBe(true);
    expect(safeEqual("a", "ab")).toBe(false);
  });
});

describe("public address", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("uses APP_URL, then Vercel's production domain, then localhost", () => {
    vi.stubEnv("APP_URL", "");
    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "");
    expect(env.appUrl).toBe("http://localhost:3000");
    expect(env.webhooksReachable).toBe(false);
    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "aividify.vercel.app");
    expect(env.appUrl).toBe("https://aividify.vercel.app");
    expect(env.webhooksReachable).toBe(true);
    vi.stubEnv("APP_URL", "https://aividify.com/");
    expect(env.appUrl).toBe("https://aividify.com");
  });
});

describe("files", () => {
  it("detects types from bytes", () => {
    const text = (s: string) => new TextEncoder().encode(s);
    expect(sniff(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe("image/png");
    expect(sniff(text("<svg onload=alert(1)>"))).toBeNull();
    expect(sniff(text("\0\0\0 ftypisom"))).toBe("video/mp4");
    expect(matches("image/png", sniff(text("<html>")))).toBe(false);
    expect(matches("video/quicktime", "video/mp4")).toBe(true);
    expect(matches("image/png", "image/jpeg")).toBe(false);
  });
  it("refuses downloads from private networks", async () => {
    for (const url of ["http://example.com/a.mp4", "https://127.0.0.1/a", "https://169.254.169.254/latest", "https://[::1]/a", "https://10.1.2.3/a", "https://[::ffff:7f00:1]/a"]) {
      await expect(assertPublicUrl(url), url).rejects.toThrow(/Refused/);
    }
    await expect(assertPublicUrl("https://8.8.8.8/a")).resolves.toBeTruthy();
  });
});

describe("stories", () => {
  it("follows headings and paragraphs and keeps every sentence", () => {
    const scenes = splitStory("Scene 1: The harbor\nA boat drifts in. Fog hangs low.\n\nMira waits on the pier. She holds a lantern.");
    expect(scenes.map((s) => s.title)).toEqual(["Scene 1: The harbor", "Scene 2"]);
    expect(scenes[1].narration).toBe("Mira waits on the pier. She holds a lantern.");
  });
  it("cuts long text and handles Hindi sentence ends", () => {
    const long = splitStory("One two three four five six seven eight nine ten. ".repeat(12), 5);
    expect(long.length).toBeGreaterThan(3);
    expect(long.map((s) => s.narration).join(" ").match(/ten\./g)).toHaveLength(12);
    expect(splitStory("राम वन गए। सीता साथ गईं।")[0].narration).toContain("सीता");
  });
  it("repeats a character's look only where they appear", () => {
    const cast = [{ name: "Mira", look: "a tall sailor in a red coat." }];
    expect(scenePrompt({ prompt: "Mira waves." }, cast)).toBe("Mira waves. Mira is a tall sailor in a red coat");
    expect(scenePrompt({ prompt: "Empty sea." }, cast)).toBe("Empty sea");
  });
  it("puts the call to action on the last ad scene", () => {
    const scenes = adScenes({ type: "social", product: "Solis bottle", description: "Keeps water cold.", audience: "", tone: "", callToAction: "Shop now" });
    expect(scenes.at(-1)!.narration).toBe("Shop now");
    expect(scenes.every((s) => s.prompt.length > 20)).toBe(true);
  });
});

describe("timeline", () => {
  const clip = (id: string, length: number, type: Clip["transition"]["type"] = "none", duration = 1): Clip =>
    ({ id, source: { type: "video", id: crypto.randomUUID() }, name: id, in: 0, out: length, length, volume: 1, transition: { type, duration } });
  it("overlaps transitions, at most half of the shorter clip", () => {
    const placed = placeClips([clip("a", 4), clip("b", 4, "dissolve"), clip("c", 1, "wipe", 3)]);
    expect(placed.map((p) => [p.start, p.end, p.overlap])).toEqual([[0, 4, 0], [3, 7, 1], [6.5, 7.5, 0.5]]);
  });
  it("splits without changing the total length", () => {
    const doc = { ...emptyDoc(), clips: [clip("a", 4), clip("b", 4)] };
    const after = splitClip(doc, 5, "new");
    expect(after.clips.map((c) => [c.id, c.in, c.out])).toEqual([["a", 0, 4], ["b", 0, 1], ["new", 1, 4]]);
    expect(docDuration(after)).toBe(docDuration(doc));
    expect(splitClip(doc, 4.05, "x")).toBe(doc);
  });
  it("sizes exports for every ratio", () => {
    expect(outputSize("4:5", 1080)).toEqual({ width: 1080, height: 1350 });
    expect(outputSize("9:16", 1080)).toEqual({ width: 1080, height: 1920 });
    expect(outputSize("16:9", 2160)).toEqual({ width: 3840, height: 2160 });
  });
  it("reads SRT and VTT and writes SRT", () => {
    let n = 0;
    const srt = "1\n00:00:01,000 --> 00:00:02,500\nHello\nthere\n";
    const captions = parseCaptions(`${srt}\n2\nbroken\n`, () => `c${n++}`);
    expect(captions).toEqual([{ id: "c0", text: "Hello\nthere", start: 1, end: 2.5 }]);
    expect(toSrt(captions)).toBe(srt);
    expect(parseCaptions("WEBVTT\n\n00:01.200 --> 00:03.000\n<b>Hi</b>", () => "x")[0]).toMatchObject({ text: "Hi", start: 1.2, end: 3 });
  });
});
