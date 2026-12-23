"""The HTTP API that Aividify talks to. It runs on a small CPU container and never holds a GPU."""

import hashlib
import hmac
import re
import time
from collections.abc import Iterator
from typing import Protocol

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import StreamingResponse

from spec import ImageJob, Job, TextJob, is_blocked, shot_prompts

LINK_SECONDS = 6 * 3600
MIN_KEY_LENGTH = 24


class Backend(Protocol):
    def start(self, mode: str, job: dict) -> str: ...

    def status(self, job_id: str) -> dict | None:
        """{"state": "queued" | "running" | "succeeded" | "failed" | "canceled", "progress"?, "code"?, "message"?}"""

    def cancel(self, job_id: str) -> None: ...

    def read_video(self, job_id: str) -> Iterator[bytes]:
        """Raises FileNotFoundError when the video is gone."""


def create_api(backend: Backend, key: str) -> FastAPI:
    if len(key) < MIN_KEY_LENGTH:
        raise RuntimeError(f"AIVIDIFY_ENGINE_KEY must have at least {MIN_KEY_LENGTH} characters")

    def sign(job_id: str, expires: int) -> str:
        return hmac.new(key.encode(), f"{job_id}.{expires}".encode(), hashlib.sha256).hexdigest()

    def authorize(authorization: str = Header(default="")) -> None:
        if not hmac.compare_digest(authorization.encode(), f"Bearer {key}".encode()):
            raise HTTPException(401, "Wrong engine key")

    api = FastAPI(title="Aividify engine", docs_url=None, redoc_url=None, openapi_url=None)
    private = [Depends(authorize)]

    def start(mode: str, job: Job) -> dict:
        data = job.model_dump(mode="json")
        if any(is_blocked(text) for text in [job.prompt, *shot_prompts(data)]):
            raise HTTPException(422, "The content policy doesn't allow sexual content.")
        return {"id": backend.start(mode, data)}

    def find(job_id: str) -> dict:
        status = backend.status(job_id) if re.fullmatch(r"[0-9a-f]{32}", job_id) else None
        if status is None:
            raise HTTPException(404, "Job not found")
        return status

    @api.get("/v1/health", dependencies=private)
    def health() -> dict:
        return {"ok": True}

    @api.post("/v1/text-to-video", dependencies=private)
    def text_to_video(job: TextJob) -> dict:
        return start("text-to-video", job)

    @api.post("/v1/image-to-video", dependencies=private)
    def image_to_video(job: ImageJob) -> dict:
        return start("image-to-video", job)

    @api.get("/v1/jobs/{job_id}", dependencies=private)
    def job_status(job_id: str) -> dict:
        status = find(job_id)
        if status["state"] == "succeeded":
            expires = int(time.time()) + LINK_SECONDS
            status = {**status, "video": f"/v1/files/{job_id}.mp4?expires={expires}&signature={sign(job_id, expires)}"}
        return {"id": job_id, **status}

    @api.delete("/v1/jobs/{job_id}", dependencies=private)
    def cancel(job_id: str) -> dict:
        """Answers with the state the job had, so the app knows whether the GPU had started."""
        before = find(job_id)["state"]
        if before in ("queued", "running"):
            backend.cancel(job_id)
        return {"id": job_id, "state": before}

    # Open to anyone holding the signed link, because the app downloads it like any other file.
    @api.get("/v1/files/{job_id}.mp4")
    def video(job_id: str, expires: int, signature: str) -> StreamingResponse:
        if expires < time.time() or not hmac.compare_digest(signature.encode(), sign(job_id, expires).encode()):
            raise HTTPException(403, "This link has expired")
        chunks = backend.read_video(job_id)
        try:
            first = next(chunks)
        except (FileNotFoundError, StopIteration):
            raise HTTPException(404, "Video not found") from None

        def body() -> Iterator[bytes]:
            yield first
            yield from chunks

        return StreamingResponse(body(), media_type="video/mp4")

    return api
