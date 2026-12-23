# Aividify

An AI video studio: text, image and video to video, character animation, stories, ads, a browser editor, credits, plans and an admin dashboard. Built with Next.js, Supabase, Stripe and the fal, Replicate and Runway APIs.

- [What works and what needs setup](docs/STATUS.md)
- [Go live](docs/DEPLOYMENT.md)
- [Run our own video engine](docs/ENGINE.md)
- [Add or change AI models](docs/PROVIDERS.md)

## Run it on your computer

You need Node 22 or newer and Docker.

```bash
npm install
npx supabase start          # local database, sign-in, storage and mail
cp .env.example .env.local  # paste in the URL and keys that the last command printed
npm run secrets             # prints ENCRYPTION_KEY and CRON_SECRET for .env.local
npm run dev
```

Open http://localhost:3000 and register. The confirmation email lands in the local mail viewer at http://127.0.0.1:54324. Then make yourself an admin and add a provider key under **Admin > Providers**:

```bash
npm run admin:grant -- you@example.com
npm run worker              # second terminal: moves queued generations along
```

Until a provider key is saved, every model says that it is unavailable. The app never shows a stand-in video.

## Tests

The tests use the local Supabase and a stand-in provider server that only exists in `tests/`. They create and change data, so never point them at production.

```bash
npm test                         # credits, queue, refunds, webhooks, access rules
npm run build && npm run test:e2e  # main workflows in Chrome (needs ffmpeg)
```

The browser tests overwrite provider keys in the local database.

The engine's own tests need Python 3.12. The ones that run the model code are skipped unless `torch` and `diffusers` are installed.

```bash
pip install pytest fastapi httpx
pytest engine/tests
```

## Where things are

| Path | What it holds |
| --- | --- |
| `src/app` | Pages and API routes |
| `src/lib/providers` | One adapter per AI provider |
| `engine` | Our own video engine, which runs on a GPU server |
| `src/lib/jobs` | Creating, running, finishing and refunding generations |
| `src/lib/editor` | Timeline model, live preview, export |
| `supabase/migrations` | Tables, access policies, credit functions, starting plans and models |
