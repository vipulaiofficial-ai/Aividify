"""Aividify's own video engine on Modal. GPUs start when a job arrives and stop when the queue is empty.

Run these in the engine folder, or use the "Video engine" workflow on GitHub:

    PYTHONPATH=. modal run app.py::prepare_models   # once: downloads the models
    PYTHONPATH=. modal deploy app.py                # publishes the API
"""

import os
import time
import uuid
from collections.abc import Iterator
from pathlib import Path

import modal

GPU = "RTX-PRO-6000"  # 96 GB keeps the whole model in memory at the lowest price per second.
IDLE_SECONDS = 60  # How long a GPU waits for the next job. You pay for this time too.
MAX_GPUS_PER_MODE = 1  # Raise this when jobs queue up. It also caps what a busy hour can cost.
KEEP_VIDEOS_SECONDS = 2 * 24 * 3600

VIDEOS = Path("/videos")

app = modal.App("aividify-engine")
models = modal.Volume.from_name("aividify-models", create_if_missing=True)
videos = modal.Volume.from_name("aividify-videos", create_if_missing=True)
jobs = modal.Dict.from_name("aividify-jobs", create_if_missing=True)

local = ("spec", "worker", "api")
gpu_image = (
    modal.Image.debian_slim(python_version="3.12")
    .pip_install(
        "torch==2.15.0", "diffusers==0.43.0", "transformers==5.27.1", "accelerate==1.16.0", "peft==0.22.0", "ftfy==6.3.1",
        "sentencepiece==0.2.3", "imageio==2.39.0", "imageio-ffmpeg==0.8.2", "pillow==13.0.0", "pydantic==2.14.4",
    )
    .add_local_python_source(*local)
)
api_image = modal.Image.debian_slim(python_version="3.12").pip_install("fastapi==0.168.4", "pydantic==2.14.4").add_local_python_source(*local)


@app.function(image=gpu_image, volumes={"/models": models}, cpu=8, memory=96 * 1024, timeout=3 * 3600)
def prepare_model(mode: str) -> None:
    import shutil

    import worker

    target = Path("/models") / mode
    if (target / "model_index.json").exists():
        print(f"{mode} is ready")
        return
    shutil.rmtree(target, ignore_errors=True)
    partial = target.with_suffix(".partial")
    shutil.rmtree(partial, ignore_errors=True)
    worker.prepare(mode, partial)
    partial.rename(target)
    models.commit()


@app.local_entrypoint()
def prepare_models() -> None:
    list(prepare_model.map(["text-to-video", "image-to-video"]))


class Canceled(Exception):
    pass


def is_canceled(job_id: str) -> bool:
    return bool(jobs.get(f"canceled:{job_id}"))


def report(job_id: str, progress: float) -> None:
    jobs[f"state:{job_id}"] = {"state": "running", "progress": round(progress, 3)}


@app.cls(
    image=gpu_image, gpu=GPU, cpu=4, memory=32 * 1024, volumes={"/models": models.read_only(), str(VIDEOS): videos},
    max_containers=MAX_GPUS_PER_MODE, scaledown_window=IDLE_SECONDS, startup_timeout=20 * 60, timeout=45 * 60,
)
class Engine:
    mode: str = modal.parameter()

    @modal.enter()
    def load(self) -> None:
        import worker

        started = time.monotonic()
        self.pipe = worker.load(self.mode, Path("/models") / self.mode)
        print(f"Loaded {self.mode} in {time.monotonic() - started:.0f} s")

    @modal.method()
    def run(self, job_id: str, job: dict) -> None:
        """Renders a clip, or the first shot of a long video."""
        import numpy as np

        import spec
        import worker

        def work() -> None:
            image = worker.fetch_image(job["image_url"]) if self.mode == "image-to-video" else None
            total = len(job["shots"]) or 1
            frames = worker.render(self.pipe, job, image, lambda p: report(job_id, p / total), spec.shot_prompts(job)[0])
            if total == 1:
                self.save(job_id, job, [frames])
            elif self.mode == "image-to-video":
                self.finish(job_id, job, frames)
            else:
                # Only the image model can continue from a frame, and it lives on another GPU.
                np.save(VIDEOS / f"{job_id}.npy", frames)
                videos.commit()
                if not is_canceled(job_id):
                    call = Engine(mode="image-to-video").continue_video.spawn(job_id, job)
                    jobs[f"call:{job_id}"] = call.object_id

        self.guard(job_id, work)

    @modal.method()
    def continue_video(self, job_id: str, job: dict) -> None:
        """Takes over a long video after its first shot."""
        import numpy as np

        def work() -> None:
            videos.reload()
            first = VIDEOS / f"{job_id}.npy"
            frames = np.load(first)
            first.unlink()
            self.finish(job_id, job, frames)

        self.guard(job_id, work)

    def finish(self, job_id: str, job: dict, first) -> None:
        import worker

        def clips():
            yield first
            for clip in worker.continue_shots(self.pipe, job, first[-1], 1, lambda p: report(job_id, p)):
                yield clip
                if is_canceled(job_id):
                    raise Canceled

        self.save(job_id, job, clips())

    def save(self, job_id: str, job: dict, clips) -> None:
        import worker

        worker.write_mp4(clips, VIDEOS / f"{job_id}.mp4", job["resolution"])
        videos.commit()
        jobs[f"state:{job_id}"] = {"state": "succeeded"}

    def guard(self, job_id: str, work) -> None:
        import worker

        if is_canceled(job_id):
            return
        started = time.monotonic()
        try:
            work()
        except Canceled:
            return
        except worker.BadInput as error:
            jobs[f"state:{job_id}"] = {"state": "failed", "code": "bad_input", "message": str(error)}
        print(f"{job_id}: {self.mode} worked for {time.monotonic() - started:.0f} s")


class ModalBackend:
    def start(self, mode: str, job: dict) -> str:
        job_id = uuid.uuid4().hex
        call = Engine(mode=mode).run.spawn(job_id, job)
        jobs[f"call:{job_id}"] = call.object_id
        return job_id

    def status(self, job_id: str) -> dict | None:
        call_id = jobs.get(f"call:{job_id}")
        if call_id is None:
            return None
        if is_canceled(job_id):
            return {"state": "canceled"}
        finished = ("succeeded", "failed")
        status = jobs.get(f"state:{job_id}") or {"state": "queued"}
        if status["state"] in finished:
            return status
        # A crash, a timeout or a lost GPU leaves no final state, so ask Modal how the call ended.
        try:
            modal.FunctionCall.from_id(call_id).get(timeout=0)
        except TimeoutError:
            return status
        except Exception as error:
            print(f"{job_id} ended with {type(error).__name__}: {error}")
            return {"state": "failed", "code": "engine_error", "message": "The video engine stopped before it finished."}
        final = jobs.get(f"state:{job_id}")
        return final if final and final["state"] in finished else status

    def cancel(self, job_id: str) -> None:
        # The mark also stops a long video that is moving between GPUs right now.
        jobs[f"canceled:{job_id}"] = True
        modal.FunctionCall.from_id(jobs[f"call:{job_id}"]).cancel()

    def read_video(self, job_id: str) -> Iterator[bytes]:
        try:
            yield from videos.read_file(f"{job_id}.mp4")
        except (FileNotFoundError, modal.exception.NotFoundError):
            raise FileNotFoundError(job_id) from None


@app.function(image=api_image, secrets=[modal.Secret.from_name("aividify-engine")], max_containers=2)
@modal.concurrent(max_inputs=50)
@modal.asgi_app(label="aividify-engine")
def api():
    from api import create_api

    return create_api(ModalBackend(), os.environ["AIVIDIFY_ENGINE_KEY"])


@app.function(image=api_image, schedule=modal.Period(days=1))
def delete_old_videos() -> None:
    """Aividify copies each video into its own storage within minutes."""
    for entry in videos.listdir("/"):
        if entry.mtime < time.time() - KEEP_VIDEOS_SECONDS:
            videos.remove_file(entry.path)
