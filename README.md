# Postherous on Cloudflare Workers

Email-powered blogging platform migrated from `paulkinlan/postherous` (Val Town) to Cloudflare Workers, D1, R2, Workers Static Assets, and Cloudflare Email Routing / Email Sending.

## Staging URL

- **Workers.dev Staging:** `https://postherous.kinlan-test.workers.dev`
- **Target Custom Domain:** `https://posthero.us` *(pending DNS & Email Routing cutover)*

## Architecture & Bindings

- **Worker Entrypoint:** `src/index.ts` exporting `{ fetch, email }`
- **Database (`DB`):** Cloudflare D1 `postherous-db` (`b97a48ac-1934-456b-a1bc-047dc60731f3`), schema in `migrations/0001_initial.sql`
- **Object Storage (`IMAGES_BUCKET`):** Cloudflare R2 `postherous-images` (`images/<filename>`)
- **Static Assets (`ASSETS`):** `./public` (`styles.css`, `admin.js`)
- **Inbound Email:** `email()` handler (`src/services/email.ts`) with RFC 5322/MIME parser (`src/lib/mime-parser.ts`), sender allowlist, SPF/DKIM/DMARC check, HTML sanitizer, and R2 attachment ingestion

## Commands

```bash
npm run dev        # Local Vite + Cloudflare Workers dev server
npm run typecheck  # tsc --noEmit
npm test           # Vitest unit & route tests
npm run build      # Vite SSR + static asset build
npm run deploy     # Build + wrangler deploy
```

## Configured Worker Secrets

All 9 secrets from `paulkinlan/postherous` are set on the Worker via `wrangler secret bulk`:

- `ADMIN_PASSWORD`
- `UPLOAD_PASSWORD`
- `ATPROTO_HANDLE`
- `ATPROTO_PASSWORD`
- `ACTIVITYPUB_PRIVATE_KEY`
- `ACTIVITYPUB_PUBLIC_KEY`
- `BASE_URL`
- `ALLOWED_EMAIL_ADDRESSES`
- `ACTIVITYPUB_DOMAIN`

Optional operational variables/secrets:
- `WEBSUB_HUB_URL` — WebSub hub URL for feed push notifications
- `SESSION_SECRET` — Dedicated HMAC key for admin session cookies (falls back to `ADMIN_PASSWORD`)
- `FROM_EMAIL` — Sender address for verification emails (defaults to `blog@<domain>`)
- `CF_ACCESS_TEAM_DOMAIN` & `CF_ACCESS_AUD` — Optional Cloudflare Access JWT verification

## `posthero.us` Cutover Checklist

1. **Custom Domain Routing:** Add `posthero.us` as a Custom Domain on the `postherous` Worker in Cloudflare Dashboard (or `routes` in `wrangler.jsonc`) and verify `https://posthero.us` serves all posts and `/images/*`.
2. **Email Routing (Inbound):** Enable Cloudflare Email Routing on `posthero.us`, and route `post@posthero.us` (or catch-all / desired alias) to the `postherous` Worker.
3. **Email Sending (Outbound Verification):** Onboard `posthero.us` in Cloudflare Email Sending (`npx wrangler email sending enable posthero.us`), uncomment `"send_email": [{ "name": "EMAIL" }]` in `wrangler.jsonc`, and redeploy (`npm run deploy`).
4. **End-to-End Email Test:** Send an email with an inline image from an `ALLOWED_EMAIL_ADDRESSES` address to `post@posthero.us`, click the verification link, and confirm publishing + ActivityPub/Bluesky syndication in `/admin` -> Federation & Logs.
5. **Cleanup:** Set Val Town HTTP/domain redirects only after confirming `posthero.us` live traffic, and delete local scratch exports once verified.
