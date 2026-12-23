"use client";
import clsx from "clsx";
import { ChevronDown, Clapperboard, Dices, Sparkles } from "lucide-react";
import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { Badge, Button, Empty, Field, Notice, Panel } from "@/components/ui";
import { Chips, Slider, Toggle } from "@/components/ui/controls";
import { toast } from "@/components/ui/toast";
import { api, videoUrl } from "@/lib/client";
import { resolutionLabel } from "@/lib/format";
import { CAMERAS, composePrompt, EXPRESSIONS, LIGHTS, PLATFORMS, SHOTS, STYLES, type Preset, type PromptParts } from "@/lib/generation/options";
import type { ModelView } from "@/lib/generation/schema";
import { aspectOptions, durationOptions, fitSettings, quote, settingsProblem, type Settings } from "@/lib/generation/settings";
import { STATUS, WORKFLOWS, type WorkflowId } from "@/lib/studio";
import { isActive, type AspectRatio, type AssetView, type JobView, type Mode, type Resolution } from "@/lib/types";
import { JobStage } from "./job-view";
import { ModelPicker } from "./model-picker";
import { UploadBox } from "./upload-box";
import { useJobs } from "./use-jobs";

const PLACEHOLDER: Record<WorkflowId, string> = {
  text: "A red fox trots through fresh snow at dawn, breath steaming, tall pines behind it",
  image: "She turns toward the window and smiles as the curtains move in the breeze",
  video: "Turn this into a hand-painted watercolor animation with soft edges",
  character: "The robot tilts its head, blinks twice and waves shyly",
  cinematic: "A lone rider crosses a salt flat as a storm gathers on the horizon",
  social: "Hands snap a glowing phone case onto a phone in one quick move",
};
const options = (list: Preset[]) => list.map((p) => ({ value: p.id, label: p.label }));

export function Workspace({ workflow, models, plan, credits, initialJobs }: {
  workflow: WorkflowId; models: ModelView[]; plan: { name: string; max_duration: number; max_resolution: number; max_concurrent_jobs: number }; credits: number; initialJobs: JobView[];
}) {
  const [prompt, setPrompt] = useState("");
  const [presets, setPresets] = useState<Omit<PromptParts, "prompt">>({
    faithful: true, style: workflow === "cinematic" ? "cinematic" : undefined, shot: workflow === "cinematic" ? "wide" : undefined, platform: workflow === "social" ? PLATFORMS[0].id : undefined,
  });
  const [input, setInput] = useState<AssetView | null>(null);
  const [performance, setPerformance] = useState<AssetView | null>(null);
  const [driven, setDriven] = useState(false);
  const [wanted, setWanted] = useState<Partial<Settings>>({ aspect: workflow === "social" ? "9:16" : "16:9", resolution: 720 });
  const [modelId, setModelId] = useState<string>();
  const [count, setCount] = useState(1);
  const [advanced, setAdvanced] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const { jobs, merge } = useJobs(initialJobs);
  const stage = useRef<HTMLDivElement>(null);

  const mode: Mode =
    workflow === "image" ? "image_to_video" : workflow === "video" ? "video_to_video"
      : workflow === "character" ? (driven ? "character" : "image_to_video") : workflow === "text" ? "text_to_video" : input ? "image_to_video" : "text_to_video";
  const usable = useMemo(() => models.filter((m) => m.modes.includes(mode)), [models, mode]);
  const model = usable.find((m) => m.id === modelId) ?? usable.find((m) => m.available) ?? usable[0];
  const caps = model?.capabilities;
  const settings = model ? fitSettings(model, mode, wanted, plan) : null;
  const source = mode === "video_to_video" ? input : mode === "character" ? performance : null;
  const cost = settings && caps && (caps.durations || source?.duration) ? quote(caps, model.credits, settings, source?.duration ?? undefined) : null;
  const usesPrompt = Boolean(caps?.prompt_max);
  const activePresets: Omit<PromptParts, "prompt"> = { ...presets, faithful: mode === "image_to_video" && presets.faithful, expression: workflow === "character" ? presets.expression : undefined };
  const finalPrompt = composePrompt({ prompt, ...activePresets });
  const set = (patch: Partial<Settings>) => setWanted((s) => ({ ...s, ...patch }));
  const setPreset = (patch: Partial<PromptParts>) => setPresets((p) => ({ ...p, ...patch }));

  const needsImage = mode === "image_to_video" || mode === "character";
  const missing = !model ? "No model supports this workflow yet."
    : !model.available ? null
    : needsImage && !input ? (workflow === "character" ? "Add a character image to continue." : "Add an image to continue.")
    : mode === "video_to_video" && !input ? "Add a video to continue."
    : mode === "character" && !performance ? "Add a performance video to continue."
    : usesPrompt && !prompt.trim() ? "Describe the video to continue."
    : settingsProblem(caps!, mode, settings!, source?.duration ?? undefined)
    ?? (usesPrompt && finalPrompt.length > caps!.prompt_max ? `This model accepts ${caps!.prompt_max} characters. Yours has ${finalPrompt.length} with presets.` : null);
  const total = (cost ?? 0) * count;
  const short = total > credits;

  const generate = async () => {
    if (!model || !settings) return;
    setSending(true);
    setError(null);
    try {
      const { jobs: created } = await api<{ jobs: JobView[] }>("/api/generations", {
        body: {
          workflow, mode, modelId: model.id, prompt: usesPrompt ? prompt : "", presets: usesPrompt ? activePresets : {}, settings, count,
          inputAssetId: mode === "text_to_video" ? undefined : input?.id, referenceAssetId: mode === "character" ? performance?.id : undefined, idempotencyKey: crypto.randomUUID(),
        },
      });
      merge(created);
      setSelected(created[0].id);
      toast.success(created.length > 1 ? `${created.length} generations started.` : "Generation started.");
      stage.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      setSending(false);
    }
  };

  const current = jobs.find((j) => j.id === selected) ?? jobs[0];
  const aspects = caps ? aspectOptions(caps, mode) : [];
  const allDurations = caps ? durationOptions(caps) : [];
  const nameOf = (id: string) => models.find((m) => m.id === id)?.name ?? id;
  const { title, intro } = WORKFLOWS.find((w) => w.id === workflow)!;

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-3xl font-bold">{title}</h1>
        <p className="mt-1 text-soft">{intro}</p>
      </div>
      <nav aria-label="Workflows" className="mb-6 flex gap-1 overflow-x-auto border-b border-line/70 pb-px [scrollbar-width:none]">
        {WORKFLOWS.map((w) => (
          <Link key={w.id} href={w.href} aria-current={w.id === workflow ? "page" : undefined}
            className={clsx("shrink-0 border-b-2 px-3.5 pt-1 pb-2.5 text-[15px] whitespace-nowrap", w.id === workflow ? "border-violet font-semibold text-ink" : "border-transparent text-soft hover:text-ink")}>{w.label}</Link>
        ))}
      </nav>

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,27rem)_minmax(0,1fr)]">
        <Panel className="space-y-6">
          {workflow === "social" && (
            <div>
              <p className="mb-1.5 text-sm font-medium">Platform</p>
              <Chips label="Platform" options={PLATFORMS.map((p) => ({ value: p.id, label: p.label }))} value={presets.platform}
                onChange={(id) => { const platform = PLATFORMS.find((p) => p.id === id); if (platform) { setPreset({ platform: id }); set({ aspect: platform.aspect }); } }} />
              <p className="mt-1.5 text-sm text-faint">{PLATFORMS.find((p) => p.id === presets.platform)?.note}</p>
            </div>
          )}
          {workflow === "character" && (
            <div>
              <p className="mb-1.5 text-sm font-medium">How should it move?</p>
              <Chips label="Animation method" value={driven ? "performance" : "prompt"} onChange={(v) => setDriven(v === "performance")}
                options={[{ value: "prompt", label: "From a description" }, { value: "performance", label: "From my performance video" }]} />
            </div>
          )}
          {workflow !== "text" && (
            <UploadBox kind={mode === "video_to_video" ? "video" : "image"} value={input} onChange={setInput}
              label={workflow === "character" ? "Character image" : mode === "video_to_video" ? "Source video" : workflow === "image" ? "Starting image" : "Starting image (optional)"}
              hint={mode === "video_to_video" && caps?.source_seconds ? `MP4, MOV or WebM, ${caps.source_seconds.min} to ${caps.source_seconds.max} seconds` : undefined} />
          )}
          {mode === "character" && (
            <UploadBox kind="video" label="Performance video" value={performance} onChange={setPerformance}
              hint={caps?.source_seconds ? `A clear view of one face, ${caps.source_seconds.min} to ${caps.source_seconds.max} seconds` : undefined} />
          )}

          <ModelPicker models={models} mode={mode} value={model} onChange={setModelId} />

          {usesPrompt && (
            <Field label="Prompt" htmlFor="prompt" aside={`${finalPrompt.length} / ${caps!.prompt_max}`}>
              <textarea id="prompt" rows={5} maxLength={5000} className="field resize-y text-base leading-relaxed" placeholder={PLACEHOLDER[workflow]} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
            </Field>
          )}
          {!usesPrompt && model && <Notice>This model follows your performance video, so it takes no prompt.</Notice>}

          {settings && caps && (
            <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
              {aspects.length > 0 && (
                <div>
                  <p className="mb-1.5 text-sm font-medium">Aspect ratio</p>
                  <Chips<AspectRatio> label="Aspect ratio" options={aspects.map((a) => ({ value: a, label: a }))} value={settings.aspect} onChange={(aspect) => aspect && set({ aspect })} />
                </div>
              )}
              <div>
                <p className="mb-1.5 text-sm font-medium">Resolution</p>
                <Chips<Resolution> label="Resolution" value={settings.resolution} onChange={(resolution) => resolution && set({ resolution })}
                  options={caps.resolutions.map((r) => ({ value: r, label: resolutionLabel(r), disabled: r > plan.max_resolution, title: r > plan.max_resolution ? `Not in the ${plan.name} plan` : undefined }))} />
              </div>
              {allDurations.length > 0 && settings.duration && (
                <div className="sm:col-span-2 lg:col-span-1 xl:col-span-2">
                  {"values" in caps.durations! ? (
                    <>
                      <p className="mb-1.5 text-sm font-medium">Duration</p>
                      <Chips label="Duration" value={settings.duration} onChange={(duration) => duration && set({ duration })}
                        options={allDurations.map((d) => ({ value: d, label: `${d} s`, disabled: d > plan.max_duration, title: d > plan.max_duration ? `Not in the ${plan.name} plan` : undefined }))} />
                      {caps.shot_seconds && settings.duration > caps.shot_seconds && (
                        <p className="mt-2 text-sm text-faint">
                          Made from {settings.duration / caps.shot_seconds} joined shots of {caps.shot_seconds} seconds. Write one sentence for each. A line that starts with &ldquo;Characters:&rdquo; is repeated in every shot.
                        </p>
                      )}
                    </>
                  ) : (
                    <Slider label="Duration" value={settings.duration} min={allDurations[0]} max={Math.max(allDurations[0], Math.min(allDurations.at(-1)!, plan.max_duration))} step={1} format={(v) => `${v} seconds`} onChange={(duration) => set({ duration })} />
                  )}
                </div>
              )}
              {caps.audio && <Toggle label="Generate audio" checked={settings.audio ?? false} onChange={(audio) => set({ audio })} />}
            </div>
          )}

          {usesPrompt && (
            <div className="space-y-4">
              {workflow === "character" && <PresetRow label="Action and expression" list={EXPRESSIONS} value={presets.expression} onChange={(expression) => setPreset({ expression })} />}
              <PresetRow label="Style" list={STYLES} value={presets.style} onChange={(style) => setPreset({ style })} />
              {(workflow === "cinematic" || workflow === "text" || workflow === "image") && <PresetRow label="Shot" list={SHOTS} value={presets.shot} onChange={(shot) => setPreset({ shot })} />}
              {mode !== "video_to_video" && <PresetRow label="Camera movement" list={CAMERAS} value={presets.camera} onChange={(camera) => setPreset({ camera })} />}
              <PresetRow label="Lighting" list={LIGHTS} value={presets.light} onChange={(light) => setPreset({ light })} />
              {mode === "image_to_video" && <Toggle label="Keep the subject faithful to the image" checked={presets.faithful ?? false} onChange={(faithful) => setPreset({ faithful })} />}
            </div>
          )}

          <div className="border-t border-line/70 pt-4">
            <button type="button" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)} className="flex min-h-9 w-full items-center justify-between text-[15px] font-medium">
              Advanced settings<ChevronDown className={clsx("size-5 text-faint transition", advanced && "rotate-180")} />
            </button>
            {advanced && settings && caps && (
              <div className="mt-4 space-y-5">
                {settings.motion !== undefined && <Slider label="Motion strength" value={settings.motion} step={0.25} low="Subtle" high="Expressive" format={(v) => `${Math.round(v * 100)}%`} onChange={(motion) => set({ motion })} />}
                {settings.creativity !== undefined && <Slider label="Creativity" value={settings.creativity} low="Follow the prompt" high="Take liberties" format={(v) => `${Math.round(v * 100)}%`} onChange={(creativity) => set({ creativity })} />}
                {caps.negative_prompt && (
                  <Field label="Negative prompt" htmlFor="negative" hint="What the video should not contain.">
                    <input id="negative" className="field" maxLength={500} value={wanted.negativePrompt ?? ""} placeholder="text, watermark, extra fingers" onChange={(e) => set({ negativePrompt: e.target.value || undefined })} />
                  </Field>
                )}
                {caps.seed && (
                  <Field label="Seed" htmlFor="seed" hint="Use the same number again to get a similar result. Leave empty for a random one.">
                    <div className="flex gap-2">
                      <input id="seed" type="number" min={0} max={2147483000} className="field" value={wanted.seed ?? ""} placeholder="Random"
                        onChange={(e) => set({ seed: e.target.value === "" ? undefined : Math.min(Math.max(Math.trunc(Number(e.target.value)), 0), 2147483000) })} />
                      <Button aria-label="Pick a random seed" onClick={() => set({ seed: Math.floor(Math.random() * 1e9) })}><Dices className="size-5" /></Button>
                    </div>
                  </Field>
                )}
                <div>
                  <p className="mb-1.5 text-sm font-medium">Number of outputs</p>
                  <Chips label="Number of outputs" value={count} onChange={(n) => n && setCount(n)} options={[1, 2, 3, 4].map((n) => ({ value: n, label: String(n), disabled: n > plan.max_concurrent_jobs, title: n > plan.max_concurrent_jobs ? `The ${plan.name} plan runs ${plan.max_concurrent_jobs} at a time` : undefined }))} />
                </div>
                {usesPrompt && finalPrompt && <div><p className="mb-1 text-sm font-medium">Prompt sent to the model</p><p className="rounded-lg bg-void/60 p-3 text-sm break-words text-soft">{finalPrompt}</p></div>}
              </div>
            )}
          </div>

          <div className="space-y-3">
            {model && !model.available && (
              <Notice tone="warn"><strong className="font-semibold">{model.name} can&apos;t be used right now.</strong> {model.reason}. {model.reason?.includes("plan") ? <Link href="/pricing" className="underline">See plans</Link> : "Nothing will be generated until the site's admin connects its provider."}</Notice>
            )}
            {error && <Notice tone="bad">{error}</Notice>}
            {short && model?.available && !missing && <Notice tone="warn">You need {total} credits and have {credits}. <Link href="/credits" className="underline">Add credits</Link></Notice>}
            <Button variant="primary" size="lg" className="w-full" busy={sending} disabled={!model?.available || Boolean(missing) || short} onClick={generate}>
              {!sending && <Sparkles className="size-5" />}Generate video{cost !== null && <span className="font-normal text-white/80">{total} credits</span>}
            </Button>
            {model?.available && missing && <p className="text-center text-sm text-faint">{missing}</p>}
          </div>
        </Panel>

        <div ref={stage} className="space-y-5 lg:sticky lg:top-6">
          <Panel>
            {current ? <JobStage key={current.id} job={current} modelName={nameOf(current.modelId)} onChange={(changed) => { merge(changed); if (!jobs.some((j) => j.id === changed[0]?.id)) setSelected(changed[0].id); }} />
              : <Empty icon={<Clapperboard className="size-9" strokeWidth={1.4} />} title="Your video will play here">Set up a shot and press Generate. You can follow its progress here.</Empty>}
          </Panel>
          {jobs.length > 1 && (
            <div>
              <h2 className="mb-2.5 text-lg font-semibold">Recent</h2>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
                {jobs.slice(0, 12).map((job) => (
                  <button key={job.id} type="button" aria-pressed={job.id === current?.id} onClick={() => setSelected(job.id)}
                    className={clsx("overflow-hidden rounded-xl border text-left transition", job.id === current?.id ? "border-violet" : "border-line hover:border-[#4a569a]")}>
                    <span className="grid aspect-video place-items-center bg-void">
                      {job.video ? <video src={`${videoUrl(job.video.id)}#t=0.1`} muted playsInline preload="metadata" className="size-full object-cover" />
                        : isActive(job.status) ? <span className="working block h-1 w-2/3 rounded-full bg-line" /> : <Badge tone={STATUS[job.status].tone}>{STATUS[job.status].label}</Badge>}
                    </span>
                    <span className="block truncate px-2.5 py-2 text-sm text-soft">{job.prompt || nameOf(job.modelId)}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function PresetRow({ label, list, value, onChange }: { label: string; list: Preset[]; value: string | undefined; onChange: (id: string | undefined) => void }) {
  return (
    <div>
      <p className="mb-1.5 text-sm font-medium">{label}</p>
      <Chips label={label} options={options(list)} value={value} onChange={onChange} clearable />
    </div>
  );
}
