"""Loads Wan 2.2 A14B and turns one job into an MP4. Runs on the GPU container."""

import io
import urllib.request
from collections.abc import Callable, Iterable
from pathlib import Path

import imageio.v2 as imageio
import numpy as np
import torch
from diffusers import AutoencoderKLWan, UniPCMultistepScheduler, WanImageToVideoPipeline, WanPipeline
from PIL import Image, ImageOps

from spec import FPS, SHOT_SECONDS, SIZES, frame_count, size_for_image

STEPS = 4
FLOW_SHIFT = 5.0
MAX_BITRATE = {"480p": "3M", "720p": "5M"}  # Keeps a 60 second video under 40 MB. Aividify's free storage takes 50 MB.
MAX_IMAGE_BYTES = 25 * 1024 * 1024
LORA_REPO = "lightx2v/Wan2.2-Lightning"
MODELS = {
    "text-to-video": (WanPipeline, "Wan-AI/Wan2.2-T2V-A14B-Diffusers", "Wan2.2-T2V-A14B-4steps-lora-rank64-Seko-V2.0"),
    "image-to-video": (WanImageToVideoPipeline, "Wan-AI/Wan2.2-I2V-A14B-Diffusers", "Wan2.2-I2V-A14B-4steps-lora-rank64-Seko-V1"),
}


class BadInput(Exception):
    """The job itself is wrong, and the message can be shown to the user."""


def prepare(mode: str, target: Path) -> None:
    """Downloads the model once and merges the 4-step LoRAs in, so a cold start only has to read files."""
    pipeline, repo, lora = MODELS[mode]
    pipe = pipeline.from_pretrained(repo, dtype=torch.bfloat16)
    pipe.load_lora_weights(LORA_REPO, weight_name=f"{lora}/high_noise_model.safetensors", adapter_name="high")
    pipe.load_lora_weights(LORA_REPO, weight_name=f"{lora}/low_noise_model.safetensors", adapter_name="low", load_into_transformer_2=True)
    pipe.fuse_lora(components=["transformer"], adapter_names=["high"])
    pipe.fuse_lora(components=["transformer_2"], adapter_names=["low"])
    pipe.unload_lora_weights()
    pipe.save_pretrained(target)


def load(mode: str, source: Path, device: str = "cuda"):
    # The video decoder needs full precision to avoid color banding.
    vae = AutoencoderKLWan.from_pretrained(source, subfolder="vae", dtype=torch.float32)
    pipe = MODELS[mode][0].from_pretrained(source, vae=vae, dtype=torch.bfloat16)
    pipe.scheduler = UniPCMultistepScheduler.from_config(pipe.scheduler.config, flow_shift=FLOW_SHIFT)
    return pipe.to(device)


def fetch_image(url: str) -> Image.Image:
    with urllib.request.urlopen(url, timeout=60) as response:
        data = response.read(MAX_IMAGE_BYTES + 1)
    if len(data) > MAX_IMAGE_BYTES:
        raise BadInput("The image is larger than 25 MB.")
    return open_image(data)


def open_image(data: bytes) -> Image.Image:
    try:
        return ImageOps.exif_transpose(Image.open(io.BytesIO(data))).convert("RGB")
    except (OSError, Image.DecompressionBombError):
        raise BadInput("The image could not be read.") from None


def render(pipe, job: dict, image: Image.Image | None, on_progress: Callable[[float], None], prompt: str | None = None, shot: int = 0) -> np.ndarray:
    """Renders one clip. Returns the frames as (frames, height, width, 3) bytes."""
    inputs = {}
    if image is None:
        width, height = SIZES[job["resolution"], job["aspect_ratio"]]
    else:
        width, height = size_for_image(*image.size, job["resolution"])
        inputs["image"] = ImageOps.fit(image, (width, height), Image.Resampling.LANCZOS)

    def step_done(_pipe, step, _timestep, kwargs):
        on_progress((step + 1) / (STEPS + 1))  # The last part is turning the result into frames.
        return kwargs

    generator = torch.Generator("cpu")
    generator.manual_seed(job["seed"] + shot) if job["seed"] is not None else generator.seed()
    frames = pipe(
        prompt=prompt or job["prompt"],
        width=width,
        height=height,
        num_frames=frame_count(min(job["duration"], SHOT_SECONDS)),
        num_inference_steps=STEPS,
        guidance_scale=1.0,  # The 4-step LoRAs are made to run without guidance.
        guidance_scale_2=1.0,
        generator=generator,
        output_type="np",
        callback_on_step_end=step_done,
        **inputs,
    ).frames[0]
    return (np.asarray(frames) * 255).round().astype(np.uint8)


def continue_shots(pipe, job: dict, last_frame: np.ndarray, first_shot: int, on_progress: Callable[[float], None]) -> Iterable[np.ndarray]:
    """Renders the remaining shots. Each one starts from the last frame of the one before, which keeps
    the people and the place alike. Small errors do add up, so late shots drift from the first."""
    shots = job["shots"]
    for index in range(first_shot, len(shots)):
        frames = render(pipe, job, Image.fromarray(last_frame), lambda p, i=index: on_progress((i + p) / len(shots)), shots[index], index)
        last_frame = frames[-1]
        yield frames[1:]  # The first frame repeats the last one of the shot before.


def write_mp4(clips: Iterable[np.ndarray], path: Path, resolution: str) -> None:
    """Joins the clips into one file, writing each as it arrives."""
    rate = MAX_BITRATE[resolution]
    params = ["-crf", "18", "-maxrate", rate, "-bufsize", rate, "-movflags", "+faststart"]
    with imageio.get_writer(path, fps=FPS, codec="libx264", quality=None, output_params=params) as writer:
        for frames in clips:
            for frame in frames:
                writer.append_data(frame)
