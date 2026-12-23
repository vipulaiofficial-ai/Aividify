import pytest
from fastapi.testclient import TestClient

from api import create_api
from spec import SIZES, frame_count, is_blocked, size_for_image

KEY = "k" * 32
AUTH = {"Authorization": f"Bearer {KEY}"}
JOB = "0" * 32


class FakeBackend:
    def __init__(self):
        self.jobs, self.started, self.canceled = {}, [], []

    def start(self, mode, job):
        self.started.append((mode, job))
        self.jobs[JOB] = {"state": "queued"}
        return JOB

    def status(self, job_id):
        return self.jobs.get(job_id)

    def cancel(self, job_id):
        self.canceled.append(job_id)

    def read_video(self, job_id):
        if self.jobs.get(job_id, {}).get("state") != "succeeded":
            raise FileNotFoundError(job_id)
        yield b"first"
        yield b"second"


@pytest.fixture
def backend():
    return FakeBackend()


@pytest.fixture
def client(backend):
    return TestClient(create_api(backend, KEY))


def test_every_private_route_needs_the_key(client):
    for method, path in [("GET", "/v1/health"), ("POST", "/v1/text-to-video"), ("POST", "/v1/image-to-video"), ("GET", f"/v1/jobs/{JOB}"), ("DELETE", f"/v1/jobs/{JOB}")]:
        assert client.request(method, path).status_code == 401
        assert client.request(method, path, headers={"Authorization": "Bearer wrong"}).status_code == 401
    assert client.get("/v1/health", headers=AUTH).status_code == 200


def test_refuses_a_short_key(backend):
    with pytest.raises(RuntimeError):
        create_api(backend, "short")


def test_a_job_from_start_to_download(client, backend):
    body = {"prompt": "A boat", "aspect_ratio": "9:16", "resolution": "720p", "duration": 5, "seed": 7, "shots": []}
    assert client.post("/v1/text-to-video", json=body, headers=AUTH).json() == {"id": JOB}
    assert backend.started == [("text-to-video", body)]
    assert client.get(f"/v1/jobs/{JOB}", headers=AUTH).json() == {"id": JOB, "state": "queued"}

    backend.jobs[JOB] = {"state": "succeeded"}
    link = client.get(f"/v1/jobs/{JOB}", headers=AUTH).json()["video"]
    video = client.get(link)
    assert (video.status_code, video.headers["content-type"], video.content) == (200, "video/mp4", b"firstsecond")
    assert client.get(link.replace(JOB, "1" * 32)).status_code == 403
    assert client.get(link.replace("expires=", "expires=9")).status_code == 403


def test_refuses_what_the_model_cannot_do(client, backend):
    good = {"prompt": "A boat"}
    for bad in [{"duration": 10}, {"resolution": "1080p"}, {"aspect_ratio": "4:5"}, {"prompt": ""}, {"seed": -1}, {"extra": 1}, {"duration": 50}, {"duration": 50, "shots": ["a"] * 9}, {"duration": 5, "shots": ["a"]}]:
        assert client.post("/v1/text-to-video", json={**good, **bad}, headers=AUTH).status_code == 422
    for url in [None, "http://example.com/a.png", "file:///etc/passwd"]:
        assert client.post("/v1/image-to-video", json={**good, "image_url": url}, headers=AUTH).status_code == 422
    blocked = client.post("/v1/text-to-video", json={"prompt": "a nude person"}, headers=AUTH)
    assert blocked.status_code == 422 and "content policy" in blocked.json()["detail"]
    hidden = client.post("/v1/text-to-video", json={**good, "duration": 50, "shots": ["a boat"] * 9 + ["a nude person"]}, headers=AUTH)
    assert "content policy" in hidden.json()["detail"]
    assert not backend.started


def test_accepts_a_long_video(client, backend):
    shots = [f"shot {i}" for i in range(12)]
    assert client.post("/v1/text-to-video", json={"prompt": "A boat", "duration": 60, "shots": shots}, headers=AUTH).status_code == 200
    assert backend.started[0][1]["shots"] == shots


def test_cancel_reports_whether_the_gpu_had_started(client, backend):
    backend.jobs[JOB] = {"state": "running"}
    assert client.delete(f"/v1/jobs/{JOB}", headers=AUTH).json()["state"] == "running"
    backend.jobs[JOB] = {"state": "succeeded"}
    client.delete(f"/v1/jobs/{JOB}", headers=AUTH)
    assert backend.canceled == [JOB]
    assert client.delete(f"/v1/jobs/{'2' * 32}", headers=AUTH).status_code == 404


def test_sizes_and_lengths_fit_the_model():
    assert (frame_count(3), frame_count(5)) == (49, 81)
    assert all(w % 16 == 0 and h % 16 == 0 for w, h in SIZES.values())
    assert size_for_image(1080, 1920, "720p") == (720, 1280)
    assert size_for_image(4000, 3000, "480p") == (720, 544)
    width, height = size_for_image(10000, 10, "480p")
    assert width / height < 2.5


def test_prompt_filter():
    assert is_blocked("NUDE portrait") and is_blocked("अश्लील दृश्य")
    assert not is_blocked("A woman in Sussex picks grapes at dawn")
