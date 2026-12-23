-- Aividify's own video engine (engine/, docs/ENGINE.md). Its model shows as unavailable until an
-- admin saves the engine's address and key in Admin > Providers.

insert into public.ai_providers (id, name, website) values
  ('aividify', 'Aividify Engine', 'https://github.com/vipulaiofficial-ai/aividify/blob/main/docs/ENGINE.md');

-- One credit is about USD 0.01. A 5 second clip needs an estimated 5 cents of GPU time at 480p and
-- 17 cents at 720p. The rest goes towards GPU start-up. Compare with the real bill after launch.
insert into public.ai_models (id, provider_id, name, description, modes, capabilities, request_map, credits_per_second, sort) values
('aividify-1', 'aividify', 'Aividify 1', 'Our own engine, running the open Wan 2.2 model. Silent videos of up to 60 seconds. English prompts work best.',
  '{text_to_video,image_to_video}',
  '{"durations":{"values":[3,5,50,60]},"default_duration":50,"shot_seconds":5,"aspect_ratios":{"text_to_video":["16:9","9:16","1:1"]},"resolutions":[480,720],"seed":true,"prompt_max":2000}',
  '{"endpoints":{"text_to_video":"text-to-video","image_to_video":"image-to-video"},
    "fields":{"prompt":"prompt","shots":"shots","seed":"seed","image":"image_url"},"duration":{"field":"duration","format":"number"},
    "aspect":{"field":"aspect_ratio"},"resolution":{"field":"resolution","values":{"480":"480p","720":"720p"}}}',
  '{"480":2,"720":5}', 5);

-- Long videos join shots of 5 seconds. A 50 second video costs 100 credits at 480p, more than the free
-- plan gives in a month, so that plan stays at 5 seconds.
update public.plans set max_duration = 60 where id <> 'free' and max_duration < 60;

update public.plans set model_ids = array_append(model_ids, 'aividify-1') where id = 'free' and model_ids is not null;
