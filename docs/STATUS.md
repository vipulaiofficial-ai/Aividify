# What works, what needs keys, what needs integration

## Fully working

Tested in Chrome against a local Supabase.

- Registration with email confirmation, sign-in, password reset, profile, account deletion
- Landing page, dashboard, creations library (save, rename, download, delete), generation history
- Story and ad planning with the built-in splitter and templates: scenes, characters, reordering, open in editor
- Video editor: trim, split, reorder, transitions, text, captions with SRT and VTT import, SRT export, music and voiceover upload, volume and fades, undo, autosave, export on the user's device
- Uploads that are checked on the server by content, not only by name
- Credits: reserve, charge on acceptance, release, refund, full history
- Plan limits, daily limits, rate limits
- Support tickets, and the admin dashboard for users, credits, plans, providers, models, jobs, errors, support, showcase and settings
- Access rules: users reach only their own rows and files, and admin actions check the role on the server

## Built, but needs your credentials

| Feature | What to add | How far it was tested |
| --- | --- | --- |
| Generating video, in every mode | A fal, Replicate or Runway key in Admin > Providers | Against a stand-in server that imitates the three APIs. **Not against the live services.** |
| Our own video engine | A Modal account, see [ENGINE.md](ENGINE.md) | Its code ran on a CPU with tiny random models. **Not on a GPU with the real model yet.** |
| Plans and credit packs | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, a price id per plan | Crediting logic only. **No live or test-mode Stripe checkout was run.** |
| Claude script assistant | `ANTHROPIC_API_KEY` | **Not called.** Without it the built-in splitter is used. |
| Emails to real people | SMTP in Supabase | Local mail viewer only |

Make one short generation with every model before you open sign-ups. Providers rename fields and retire models.

## Needs an integration that isn't built

- Automatic captions (speech to text)
- AI voiceover (text to speech) and AI music
- Stock footage and music library
- Upscaling
- Payment gateways other than Stripe, such as Razorpay
- Direct Google Veo and Kling accounts. Both are reached through fal.
- Social publishing. Videos are downloaded, then posted by hand.

## Good to know

- **Credit prices are estimates.** They assume one credit is about one US cent of provider cost. Compare them with your provider bills.
- No connected model makes 4:5 video. Choose 4:5 in the editor to export that shape.
- Export needs a current Chrome, Edge or Safari. Only Chrome was tested. Browsers that can't write MP4 export WebM.
- Terms of service and a privacy policy are not written. You need both before you take payments.
