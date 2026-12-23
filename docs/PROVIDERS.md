# AI models and providers

## Change or add a model

A model is a row in `ai_models`. Edit an existing one in **Admin > Models**. Its technical settings have three parts:

- `modes`: `text_to_video`, `image_to_video`, `video_to_video`, `character`
- `capabilities`: what the studio may offer. A control the model lacks is not shown, and the server refuses it.
- `request_map`: how our settings become the provider's request

```json
{
  "modes": ["text_to_video"],
  "capabilities": {
    "durations": { "values": [5, 10] },
    "aspect_ratios": { "text_to_video": ["16:9", "9:16"] },
    "resolutions": [720, 1080],
    "seed": true, "negative_prompt": true,
    "prompt_max": 2000
  },
  "request_map": {
    "endpoints": { "text_to_video": "owner/model/text-to-video" },
    "fields": { "prompt": "prompt", "seed": "seed", "negative_prompt": "negative_prompt" },
    "duration": { "field": "duration", "format": "string" },
    "aspect": { "field": "aspect_ratio" },
    "resolution": { "field": "resolution", "values": { "720": "720p", "1080": "1080p" } }
  }
}
```

`src/lib/generation/schema.ts` lists every option. Our own engine (`aividify`) is described in [ENGINE.md](ENGINE.md). To add a model from fal, Replicate or Runway, insert a row in a new migration. `supabase/migrations/20261223000004_catalogue.sql` has twelve examples.

## Add a provider

1. Write an adapter in `src/lib/providers/` that implements `ProviderAdapter` from `types.ts`.
2. Register it in `src/lib/providers/index.ts`.
3. Add a row to `ai_providers` in a migration.

## What happens to credits

1. **Generate** reserves the credits and queues the job.
2. When the provider accepts the job, the reservation becomes a charge.
3. If the provider turns it down, the reservation is released and nothing is charged.
4. If an accepted job fails or times out, the credits are refunded once.
5. If a safety filter blocks it, the setting "Refund safety rejections" decides.
