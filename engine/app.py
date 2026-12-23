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


@app.cls(
    image=gpu_image, gpu=GPU, cpu=4, memory=32 * 1024, volumes={"/models": models.read_only(), "/videos": videos},
    max_containers=MAX_GPUS_PER_MODE, scaledown_window=IDLE_SECONDS, startup_timeout=20 * 60, timeout=15 * 60,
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
        import worker

        started = time.monotonic()
        jobs[f"state:{job_id}"] = {"state": "running"}
        try:
            image = worker.fetch_image(job["image_url"]) if self.mode == "image-to-video" else None
            frames = worker.render(self.pipe, job, image, lambda p: jobs.put(f"state:{job_id}", {"state": "running", "progress": p}))
            worker.write_mp4(frames, Path("/videos") / f"{job_id}.mp4")
            videos.commit()
        except worker.BadInput as error:
            jobs[f"state:{job_id}"] = {"state": "failed", "code": "bad_input", "message": str(error)}
            return
        jobs[f"state:{job_id}"] = {"state": "succeeded"}
        print(f"{job_id}: {job['resolution']}, {job['duration']} s of video in {time.monotonic() - started:.0f} s")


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
        finished = ("succeeded", "failed", "canceled")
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
        modal.FunctionCall.from_id(jobs[f"call:{job_id}"]).cancel()
        jobs[f"state:{job_id}"] = {"state": "canceled"}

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
        if entry.path.endswith(".mp4") and entry.mtime < time.time() - KEEP_VIDEOS_SECONDS:
            videos.remove_file(entry.path)
