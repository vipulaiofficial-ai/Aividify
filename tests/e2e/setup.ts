import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { ENGINE_KEY, GOOD_KEY } from "../support/mock-provider";
import { control, db, makeUser, signIn } from "./helpers";

test("an admin sees unavailable models, then connects the providers", async ({ page }) => {
  mkdirSync("test-results/media", { recursive: true });
  const ff = (...args: string[]) => execFileSync("ffmpeg", ["-y", "-loglevel", "error", ...args]);
  ff("-f", "lavfi", "-i", "color=c=0x3355aa:s=640x360:d=1", "-frames:v", "1", "test-results/media/start.png");
  ff("-f", "lavfi", "-i", "sine=660:d=6", "test-results/media/music.wav");
  ff("-f", "lavfi", "-i", "testsrc=s=480x480:r=24:d=3", "-c:v", "libx264", "-pix_fmt", "yuv420p", "test-results/media/own.mp4");
  await control({ behavior: "ok", polls: 2 });
  await db().from("ai_providers").update({ key_ciphertext: null, key_last4: null, last_check_ok: null, last_check_at: null }).neq("id", "");

  const admin = await makeUser({ admin: true });
  await signIn(page, admin.email);
  await page.goto("/studio/text");
  await expect(page.getByText("can't be used right now")).toBeVisible();
  await page.getByLabel("Prompt").fill("A fox in snow");
  await expect(page.getByRole("button", { name: /^Generate/ }).last()).toBeDisabled();

  await page.goto("/admin/providers");
  for (const [name, id] of [["Aividify Engine", "aividify"], ["fal", "fal"], ["Replicate", "replicate"], ["Runway", "runway"]]) {
    const field = page.getByLabel(new RegExp(`${name}.* API key`, "i"));
    const card = page.locator("section").filter({ has: field });
    if (id === "fal") {
      await field.fill("wrong-key-123");
      await card.getByRole("button", { name: "Save" }).click();
      await expect(card.getByText("Check failed")).toBeVisible();
    }
    await field.fill(id === "aividify" ? ENGINE_KEY : GOOD_KEY);
    await card.getByRole("button", { name: "Save" }).click();
    await expect(card.getByText("Connected")).toBeVisible();
    await expect(card.getByText("Key ending in good")).toBeVisible();
  }
  const { data } = await db().from("ai_providers").select("key_ciphertext");
  for (const row of data!) expect(row.key_ciphertext).not.toContain(GOOD_KEY);
});
