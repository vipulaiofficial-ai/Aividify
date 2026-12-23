# Our own video engine

`engine/` runs the open-weight model Wan 2.2 A14B on a GPU server in our own [Modal](https://modal.com) account. No video API company is involved. Modal rents the GPU by the second and stops it when nobody is generating.

It makes silent videos of 3, 5, 50 or 60 seconds from text or from an image, in 480p or 720p, at 16 frames a second.

## Videos of 50 and 60 seconds

The model makes 5 seconds at a time, so the engine makes 10 or 12 shots and joins them into one file.

- Write one sentence for each shot. With fewer sentences, one sentence covers several shots.
- A line that starts with `Characters:` is repeated in every shot: `Characters: Mira, a tall sailor in a red coat`.
- Each shot starts from the last frame of the one before, which keeps the people and the place alike. The match isn't perfect: faces and colors drift slowly, and a sudden change of place comes out as a morph, not a clean cut.
- The file stays under 40 MB. Supabase's free plan takes 50 MB per file and 1 GB in all, so it holds at least 25 of these videos.
- They cost 100 credits at 480p and 250 at 720p for 50 seconds. The free plan stays at 5 seconds, because it gives 50 credits a month.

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

| One 50 second video | 480p | 720p |
| --- | --- | --- |
| While the GPUs are already running | about $0.50 | about $1.70 |
| Alone, with start-up of both GPUs | about $0.85 | about $2.00 |
| How many fit in $30 a month | about 35 to 55 | about 15 |

Downloading the models costs a few dollars at most, once. Their storage fits in Modal's free 1 TiB.

### Without a payment card

We found no free way that is dependable enough for the site.

| Service | Without a card | Problem |
| --- | --- | --- |
| [Hugging Face ZeroGPU](https://huggingface.co/docs/hub/spaces-zerogpu) | 5 minutes of GPU a day, on an account older than 30 days | One 50 second video needs about 8 to 10 minutes, so about 15 a month at best. Meant for demos. [One user](https://discuss.huggingface.co/t/free-account-31-days-old-email-verified-0-spaces-not-offered-zerogpu-gradio-sdk-gated-as-paid/190930) reports that the option isn't offered to them. |
| [Lightning AI](https://www.usagepricing.com/blueprint/lightning-ai) | $5 once | About one hour of GPU, so a handful of videos |
| [Google Colab](https://research.google.com/colaboratory/faq.html) | A small GPU | The rules forbid serving a website from it |
| Kaggle | About 30 hours a week on small GPUs | Notebooks only, with no way to serve a website. We couldn't read its terms on commercial use. |

ZeroGPU could work for a personal test. It would need its own version of the engine.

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
