# Our own video engine

`engine/` runs the open-weight model Wan 2.2 A14B on a GPU server in our own [Modal](https://modal.com) account. No video API company is involved. Modal rents the GPU by the second and stops it when nobody is generating.

It makes silent 3 or 5 second clips from text or from an image, in 480p or 720p, at 16 frames a second.

## Set it up

All of this works in a phone's browser.

1. **Modal**: create an account and add a payment method, which Modal requires. Then open **Usage & Billing** and set the workspace budget. That is the hard cap on what the engine can spend.
2. **Modal > Settings > API tokens**: create a token.
3. **GitHub > this repository > Settings > Secrets and variables > Actions**: add three secrets. Only the account that owns the repository can do this.
   - `MODAL_TOKEN_ID` and `MODAL_TOKEN_SECRET`, from step 2
   - `AIVIDIFY_ENGINE_KEY`, a password you make up, with at least 24 letters and numbers and no `#`
4. **GitHub > Actions > Video engine > Run workflow**, with `deploy`. The first run downloads the models and can take an hour or more.
5. Open the finished run. Its summary shows the engine's address. In Aividify, open **Admin > Providers > Aividify Engine** and paste `address#key` in one piece.
6. Make one 480p clip and one 720p clip, then compare the credit prices in **Admin > Models** with the bill in Modal.

To switch the engine off, run the same workflow with `stop`.

## What it costs

Modal charged $0.000942 a second for the RTX PRO 6000 in December 2026, or about $0.0011 with its processor and memory. The [Starter plan](https://modal.com/pricing) includes $30 of credit every month.

| One 5 second clip | 480p | 720p |
| --- | --- | --- |
| While the GPU is already running | about $0.05 | about $0.17 |
| Alone, with GPU start-up and the idle minute after it | about $0.20 | about $0.30 |

These are estimates. The 480p time comes from a [published test](https://unified-sciences.com/blog/video-distillation/) on an older GPU, an A100: 48 seconds. The 720p time is scaled from it. We haven't measured either on our own server.

Downloading the models costs a few dollars at most, once. Their storage fits in Modal's free 1 TiB.

## Why Wan 2.2

| Model | License | Why or why not |
| --- | --- | --- |
| **Wan 2.2 A14B** | Apache 2.0 | Free for any commercial use. Text and image to video. No sound. |
| LTX-2.5 | [Its own license](https://github.com/Lightricks/LTX-2/blob/main/LICENSE-2_x) | Newer, faster and has sound, but the license forbids products that compete with the maker's own, and LTX Studio is a video generator like Aividify. It needs a written agreement first. |
| MiniMax H3 | Its own license | The best open model in public rankings, but not licensed for use in the US, EU, UK or South Korea. |
| Kandinsky 6.0 | MIT | Has sound. Makes 480p and needs a second model for more. Too new to have independent quality tests. |
| Wan 2.5, 2.7 and 3 | None | The weights were never published, so they only exist as paid APIs. |

Checked in December 2026.

## Before you let the public in

The model has no safety filter. The engine refuses prompts with obvious sexual words, and nothing more: it doesn't look at uploaded images or finished videos. Add real moderation before strangers can generate.

## How it fits together

1. The adapter `src/lib/providers/aividify.ts` sends a job to the API in `engine/api.py`, which runs on a small CPU server.
2. `engine/app.py` starts a GPU for that mode. `engine/worker.py` loads the model and renders the clip in 4 steps with the [Lightning LoRAs](https://huggingface.co/lightx2v/Wan2.2-Lightning).
3. Aividify asks for the status until the clip is ready, then copies it into its own storage. The engine deletes its copy after 2 days.

One GPU at a time runs for each mode, so extra jobs wait in line. Raise `MAX_GPUS_PER_MODE` in `engine/app.py` when the wait gets long.
