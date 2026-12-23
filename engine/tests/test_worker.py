"""Runs the real pipelines on the CPU with tiny random models, so it checks the code and not the picture."""

import io

import pytest

torch = pytest.importorskip("torch")
pytest.importorskip("diffusers")

import imageio.v2 as imageio
import numpy as np
from diffusers import AutoencoderKLWan, UniPCMultistepScheduler, WanImageToVideoPipeline, WanPipeline, WanTransformer3DModel
from PIL import Image
from safetensors.torch import save_file
from transformers import AutoTokenizer, T5Config, UMT5EncoderModel

import worker


def tiny_model(mode, folder, tokenizer):
    torch.manual_seed(0)
    image = mode == "image-to-video"

    def transformer():
        return WanTransformer3DModel(
            patch_size=(1, 2, 2), num_attention_heads=2, attention_head_dim=12, in_channels=36 if image else 16, out_channels=16,
            text_dim=32, freq_dim=256, ffn_dim=32, num_layers=1, cross_attn_norm=True, qk_norm="rms_norm_across_heads", rope_max_seq_len=32,
        )

    config = T5Config(vocab_size=300, d_model=32, d_kv=8, d_ff=32, num_layers=1, num_heads=2, model_type="umt5")
    parts = dict(
        tokenizer=tokenizer, text_encoder=UMT5EncoderModel(config),
        vae=AutoencoderKLWan(base_dim=3, z_dim=16, dim_mult=[1, 1, 1, 1], num_res_blocks=1, temperal_downsample=[False, True, True]),
        scheduler=UniPCMultistepScheduler(prediction_type="flow_prediction", use_flow_sigmas=True, flow_shift=3.0),
        transformer=transformer(), transformer_2=transformer(), boundary_ratio=0.9 if image else 0.875,
    )
    if image:
        WanImageToVideoPipeline(**parts, image_encoder=None, image_processor=None).save_pretrained(folder)
    else:
        WanPipeline(**parts).save_pretrained(folder)


@pytest.fixture
def tokenizer(tmp_path):
    """One token per letter. The real tokenizer needs a download."""
    from tokenizers import Tokenizer, models, pre_tokenizers
    from transformers import PreTrainedTokenizerFast

    vocab = {"<pad>": 0, "</s>": 1, "<unk>": 2, **{chr(c): c - 90 for c in range(97, 123)}}
    raw = Tokenizer(models.WordLevel(vocab, unk_token="<unk>"))
    raw.pre_tokenizer = pre_tokenizers.Split("", "isolated")
    PreTrainedTokenizerFast(tokenizer_object=raw, pad_token="<pad>", eos_token="</s>", unk_token="<unk>").save_pretrained(tmp_path / "tok")
    return AutoTokenizer.from_pretrained(tmp_path / "tok")


@pytest.mark.parametrize("mode", ["text-to-video", "image-to-video"])
def test_renders_a_playable_video(mode, tmp_path, tokenizer, monkeypatch):
    monkeypatch.setitem(worker.SIZES, ("480p", "9:16"), (32, 48))
    monkeypatch.setattr(worker, "size_for_image", lambda *_: (32, 48))
    monkeypatch.setattr(worker, "frame_count", lambda _: 9)
    tiny_model(mode, tmp_path / "model", tokenizer)
    pipe = worker.load(mode, tmp_path / "model", device="cpu")
    assert pipe.scheduler.config.flow_shift == worker.FLOW_SHIFT

    experts = set()
    pipe.transformer.register_forward_hook(lambda *_: experts.add("high"))
    pipe.transformer_2.register_forward_hook(lambda *_: experts.add("low"))
    job = {"prompt": "a boat", "resolution": "480p", "aspect_ratio": "9:16", "duration": 3, "seed": 5, "shots": []}
    image = Image.new("RGB", (300, 400), "teal") if mode == "image-to-video" else None
    progress = []
    frames = worker.render(pipe, job, image, progress.append)
    assert frames.shape == (9, 48, 32, 3) and frames.dtype == np.uint8
    assert progress == [0.2, 0.4, 0.6, 0.8]
    assert experts == {"high", "low"}
    assert np.array_equal(frames, worker.render(pipe, job, image, progress.append)), "the same seed gives the same video"

    worker.write_mp4([frames], tmp_path / "out.mp4", "480p")
    data = (tmp_path / "out.mp4").read_bytes()
    assert data.index(b"moov") < data.index(b"mdat"), "browsers can start before the download ends"
    assert imageio.get_reader(tmp_path / "out.mp4").count_frames() == 9


def test_a_long_video_continues_each_shot_from_the_last_frame(tmp_path, tokenizer, monkeypatch):
    monkeypatch.setattr(worker, "size_for_image", lambda *_: (32, 48))
    monkeypatch.setattr(worker, "frame_count", lambda _: 9)
    tiny_model("image-to-video", tmp_path / "model", tokenizer)
    pipe = worker.load("image-to-video", tmp_path / "model", device="cpu")
    calls = []
    render = worker.render
    monkeypatch.setattr(worker, "render", lambda *a: calls.append((np.asarray(a[2]), a[4], a[5])) or render(*a))

    job = {"prompt": "a", "resolution": "480p", "duration": 50, "seed": 5, "shots": ["a", "b", "c", "d"]}
    first = np.random.default_rng(0).integers(0, 255, (9, 48, 32, 3), np.uint8)
    progress = []
    clips = list(worker.continue_shots(pipe, job, first[-1], 1, progress.append))
    assert [c[1:] for c in calls] == [("b", 1), ("c", 2), ("d", 3)]
    assert np.array_equal(calls[0][0], first[-1]) and np.array_equal(calls[1][0], clips[0][-1])
    assert progress == sorted(progress) and progress[0] > 0.25

    worker.write_mp4([first, *clips], tmp_path / "long.mp4", "480p")
    assert imageio.get_reader(tmp_path / "long.mp4").count_frames() == 9 + 3 * 8


def test_the_longest_video_fits_the_free_storage_limit(tmp_path):
    """Noise is the hardest thing to compress, so real videos are smaller."""
    noise = np.random.default_rng(0).integers(0, 255, (80, 720, 1280, 3), np.uint8)
    worker.write_mp4([noise], tmp_path / "noise.mp4", "720p")
    assert (tmp_path / "noise.mp4").stat().st_size * 12 < 50 * 1000 * 1000


@pytest.mark.parametrize("mode", ["text-to-video", "image-to-video"])
def test_prepare_merges_each_lora_into_its_own_expert(mode, tmp_path, tokenizer, monkeypatch):
    tiny_model(mode, tmp_path / "base", tokenizer)
    pipeline = worker.MODELS[mode][0]
    before = pipeline.from_pretrained(tmp_path / "base")
    (tmp_path / "loras" / "v1").mkdir(parents=True)
    for name, scale in (("high", 1.0), ("low", 2.0)):
        # The names that the published LoRA files use.
        layer = "diffusion_model.blocks.0.self_attn.q"
        lora = {f"{layer}.lora_down.weight": torch.ones(4, 24), f"{layer}.lora_up.weight": torch.full((24, 4), scale), f"{layer}.alpha": torch.tensor(4.0)}
        save_file(lora, tmp_path / "loras" / "v1" / f"{name}_noise_model.safetensors")
    monkeypatch.setattr(worker, "LORA_REPO", str(tmp_path / "loras"))
    monkeypatch.setitem(worker.MODELS, mode, (pipeline, str(tmp_path / "base"), "v1"))

    worker.prepare(mode, tmp_path / "ready")
    after = worker.load(mode, tmp_path / "ready", device="cpu")
    for expert, change in (("transformer", 4.0), ("transformer_2", 8.0)):
        old, new = (getattr(p, expert).blocks[0].attn1.to_q.weight.float() for p in (before, after))
        assert torch.allclose(new - old, torch.full_like(old, change), atol=0.05), expert


def test_reads_images_and_refuses_other_files():
    buffer = io.BytesIO()
    Image.new("RGBA", (20, 10)).save(buffer, "PNG")
    assert worker.open_image(buffer.getvalue()).mode == "RGB"
    with pytest.raises(worker.BadInput):
        worker.open_image(b"<svg/>")
