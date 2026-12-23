"""What the engine accepts, and how settings become numbers for the model. No GPU or Modal code here."""

import re
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, HttpUrl, UrlConstraints, model_validator

SHOT_SECONDS = 5  # The longest clip the model makes in one go. Longer videos are joined from these.
FPS = 16  # Wan 2.2 A14B is trained at 16 frames a second.
SIZES = {
    ("480p", "16:9"): (832, 480),
    ("480p", "9:16"): (480, 832),
    ("480p", "1:1"): (624, 624),
    ("720p", "16:9"): (1280, 720),
    ("720p", "9:16"): (720, 1280),
    ("720p", "1:1"): (960, 960),
}
AREAS = {"480p": 832 * 480, "720p": 1280 * 720}

Mode = Literal["text-to-video", "image-to-video"]
Resolution = Literal["480p", "720p"]


Prompt = Annotated[str, Field(min_length=1, max_length=2000)]


class Job(BaseModel):
    model_config = ConfigDict(extra="forbid")

    prompt: Prompt
    shots: list[Prompt] = Field(default=[], description="For 50 and 60 seconds: what happens in each 5 second shot")
    resolution: Resolution = "480p"
    duration: Literal[3, 5, 50, 60] = 5
    seed: int | None = Field(default=None, ge=0, le=2**32 - 1)

    @model_validator(mode="after")
    def one_prompt_per_shot(self):
        needed = self.duration // SHOT_SECONDS if self.duration > SHOT_SECONDS else 0
        if len(self.shots) != needed:
            raise ValueError(f"{self.duration} seconds needs {needed} shots, not {len(self.shots)}")
        return self


class TextJob(Job):
    aspect_ratio: Literal["16:9", "9:16", "1:1"] = "16:9"


class ImageJob(Job):
    """The video follows the shape of the image."""

    image_url: Annotated[HttpUrl, UrlConstraints(allowed_schemes=["https"], max_length=4000)]


def frame_count(seconds: int) -> int:
    """The model works on 4k + 1 frames."""
    return seconds * FPS + 1


def size_for_image(width: int, height: int, resolution: str) -> tuple[int, int]:
    """Keeps the image's shape and the pixel count of the resolution, in multiples of 16."""
    ratio = min(max(width / height, 9 / 21), 21 / 9)
    area = AREAS[resolution]
    return int((area * ratio) ** 0.5) // 16 * 16, int((area / ratio) ** 0.5) // 16 * 16


# A first line of defence only. The model has no safety filter of its own.
_BLOCKED = re.compile(
    r"\b(nudes?|nudity|naked|nsfw|porn\w*|xxx|sex|sexy|sexual\w*|erotic\w*|topless|undress\w*|genitals?|rape\w*|nang[ai]|ashleel)\b"
    r"|नंगा|नंगी|नग्न|अश्लील|सेक्स|बलात्कार",
    re.IGNORECASE,
)


def shot_prompts(job: dict) -> list[str]:
    return job["shots"] or [job["prompt"]]


def is_blocked(prompt: str) -> bool:
    return bool(_BLOCKED.search(prompt))
