"""Runs the Modal functions in this process, with a dict for the shared state and a fake renderer."""

import pytest

np = pytest.importorskip("numpy")
modal = pytest.importorskip("modal")
pytest.importorskip("torch")
pytest.importorskip("diffusers")

import app
import worker

JOB = {"prompt": "a", "shots": [], "resolution": "480p", "aspect_ratio": "9:16", "duration": 5, "seed": 1, "image_url": "https://example.com/a.png"}
LONG = {**JOB, "duration": 50, "shots": [f"shot {i}" for i in range(10)]}


class FakeVolume:
    def commit(self): ...

    def reload(self): ...


@pytest.fixture
def rendered(tmp_path, monkeypatch):
    shots = []

    def render(pipe, job, image, on_progress, prompt=None, shot=0):
        shots.append((pipe, prompt))
        on_progress(0.8)
        return np.full((81, 48, 32, 3), shot * 20, np.uint8)

    monkeypatch.setattr(app, "jobs", {})
    monkeypatch.setattr(app, "videos", FakeVolume())
    monkeypatch.setattr(app, "VIDEOS", tmp_path)
    monkeypatch.setattr(worker, "load", lambda mode, _: mode)
    monkeypatch.setattr(worker, "fetch_image", lambda _: "image")
    monkeypatch.setattr(worker, "render", render)
    return shots


def frames(path):
    return worker.imageio.get_reader(path).count_frames()


def engine(mode):
    return app.Engine(mode=mode)


@pytest.mark.parametrize("mode", ["text-to-video", "image-to-video"])
def test_a_single_clip(mode, rendered, tmp_path):
    engine(mode).run.local("j", JOB)
    assert app.jobs["state:j"] == {"state": "succeeded"}
    assert frames(tmp_path / "j.mp4") == 81


def test_a_long_video_from_an_image_stays_on_one_gpu(rendered, tmp_path):
    engine("image-to-video").run.local("j", LONG)
    assert rendered == [("image-to-video", s) for s in LONG["shots"]]
    assert app.jobs["state:j"] == {"state": "succeeded"}
    assert frames(tmp_path / "j.mp4") == 81 + 9 * 80  # 50 seconds


def test_a_long_video_from_text_moves_to_the_image_model(rendered, tmp_path, monkeypatch):
    spawned = []

    class NextEngine:
        def __init__(self, mode):
            self.continue_video = self
            self.mode = mode

        def spawn(self, *args):
            spawned.append((self.mode, *args))
            return type("Call", (), {"object_id": "second"})

    real = app.Engine
    monkeypatch.setattr(app, "Engine", NextEngine)
    real(mode="text-to-video").run.local("j", LONG)
    assert spawned == [("image-to-video", "j", LONG)]
    assert app.jobs["call:j"] == "second"
    assert app.jobs["state:j"]["progress"] == pytest.approx(0.08)

    real(mode="image-to-video").continue_video.local("j", LONG)
    assert [prompt for _, prompt in rendered] == LONG["shots"]
    assert frames(tmp_path / "j.mp4") == 801
    assert not (tmp_path / "j.npy").exists()


def test_cancel_stops_between_shots(rendered, monkeypatch):
    real = worker.render

    def cancel_on_third(*args):
        if len(rendered) == 2:
            app.jobs["canceled:j"] = True
        return real(*args)

    monkeypatch.setattr(worker, "render", cancel_on_third)
    engine("image-to-video").run.local("j", LONG)
    assert len(rendered) == 3
    app.jobs["call:j"] = "x"
    assert app.ModalBackend().status("j") == {"state": "canceled"}
