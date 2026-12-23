# Go live

## 1. Supabase

1. Create a project, then load the database:
   ```bash
   npx supabase login
   npx supabase link --project-ref YOUR_REF
   npx supabase db push
   ```
2. **Authentication > URL configuration**: set the site URL to your domain and add `https://YOUR_DOMAIN/**` as a redirect URL.
3. **Authentication > Sign in**: keep email confirmation on and set the minimum password length to 8.
4. **Authentication > SMTP**: add your own mail service. The built-in one only reaches members of your Supabase organization, and sends 2 emails an hour. Until you add your own, nobody else can confirm an account.
5. **Storage > Settings**: raise the upload limit to 500 MB. The free plan caps files at 50 MB, which blocks longer videos.

The migrations create the private `assets` and `videos` buckets and the public `showcase` bucket.

## 2. The app

Host it anywhere that runs Next.js on Node 22. Set every value from `.env.example`:

- `APP_URL` is your public https address. Provider webhooks go there. On Vercel you can leave it out if **Enable access to System Environment Variables** is on in the project's environment variable settings.
- Set the values before the first build. The build stops if the Supabase values are missing, and changed values need a redeploy.
- `npm run secrets` creates `ENCRYPTION_KEY` and `CRON_SECRET`. **Back up `ENCRYPTION_KEY`.** Without it, saved provider keys can't be opened and must be entered again.
- `SUPABASE_SECRET_KEY`, `STRIPE_SECRET_KEY` and `ANTHROPIC_API_KEY` are server secrets.

On Vercel, `vercel.json` runs the app's functions in Stockholm (`arn1`), next to a Supabase project in `eu-north-1`. If your Supabase project is in another region, change it to [the closest one](https://vercel.com/docs/regions#region-list).

## 3. The background worker

Open pages and webhooks move jobs along, but only the worker guarantees that jobs finish, time out and get refunded when nobody is watching. Choose one:

- **Vercel Pro**: add this entry to `vercel.json`. The free plan allows only daily jobs and refuses it.
  ```json
  { "crons": [{ "path": "/api/cron/worker", "schedule": "* * * * *" }] }
  ```
- **Supabase**: turn on `pg_cron` and `pg_net`, then run:
  ```sql
  -- Once. Creates the secret inside the database, so nobody has to type it.
  select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'aividify_cron_secret');

  select cron.schedule('aividify-worker', '* * * * *', $$
    select net.http_get('https://YOUR_DOMAIN/api/cron/worker',
      headers := jsonb_build_object('Authorization', 'Bearer ' ||
        (select decrypted_secret from vault.decrypted_secrets where name = 'aividify_cron_secret')),
      timeout_milliseconds := 60000)
  $$);
  ```
  `CRON_SECRET` in the app must be the same value. Section 6 shows how to read it.
- **Your own server**: keep `npm run worker` running.

## 4. AI providers

1. Register in your live app, then run `npm run admin:grant -- you@example.com` with the live Supabase values.
2. In **Admin > Providers**, paste a key. It is tested, encrypted and never shown again.
3. In **Admin > Models**, compare the credit prices with your provider's prices, and turn off models you don't want.
4. Set a spending limit in each provider's own dashboard.

## 5. Stripe

1. Create a monthly recurring price for each paid plan, and paste its `price_…` id in **Admin > Plans**. Make the amounts match.
2. Add a webhook to `https://YOUR_DOMAIN/api/webhooks/stripe` with these events:
   `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`
3. Set `STRIPE_WEBHOOK_SECRET` to that webhook's signing secret.
4. Turn on the customer portal in Stripe and allow plan changes and cancellation.
5. Buy a plan and a credit pack in Stripe's test mode first.

## 6. Without a terminal

Everything above can be done in a browser, a phone's included.

- **Secrets**: run this once in the Supabase SQL editor and paste the result into the **Key** field of Vercel's environment variables form, which splits it into separate values. Running it again makes a different `ENCRYPTION_KEY`, so save the first one.
  ```sql
  select 'ENCRYPTION_KEY=' || encode(extensions.gen_random_bytes(32), 'base64') || chr(10) ||
         'CRON_SECRET=' || decrypted_secret
  from vault.decrypted_secrets where name = 'aividify_cron_secret';
  ```
- **First admin**: register in the live app, then run this in the SQL editor:
  ```sql
  update public.profiles set role = 'admin' where email = 'you@example.com';
  ```

## What hosting costs

| | Free | Paid |
| --- | --- | --- |
| Vercel | Hobby: non-commercial use only, cron jobs once a day | Pro: $20 per developer a month |
| Supabase | 1 GB of files, 50 MB per file, 5 GB of traffic, paused after a week without use | Pro: from $25 a month |

Vercel Hobby can't deploy a private repository that an organization owns, and for other private repositories every commit author must own the Vercel account. A public repository has no such limit.

To connect a repository that belongs to a personal GitHub account, sign in to Vercel with that account. [Collaborators can't connect it](https://vercel.com/docs/git/vercel-for-github#check-your-repository-permissions).

Checked in December 2026.

## Before you announce it

- [ ] One real generation per enabled model, including one that fails, with its refund in Credits
- [ ] A test purchase, an upgrade and a cancellation
- [ ] A password reset to a real inbox
- [ ] Terms of service and a privacy policy
- [ ] Database backups on
