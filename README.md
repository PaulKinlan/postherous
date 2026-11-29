# Postherous

An email-powered blogging and social-syndication platform running natively on **Cloudflare Workers**, **Cloudflare D1**, **Cloudflare R2**, **Cloudflare Email Routing**, and **Cloudflare Email Sending**. Send an email with inline or attached images to publish a post, click the 24-hour verification link, and automatically syndicate to RSS/Atom/JSON Feed, WebSub, ActivityPub (Fediverse), and Bluesky (AT Protocol).

**Live:** [https://posthero.us](https://posthero.us)

## Features

- **Email-to-Blog Publishing (`email()` Handler):** Parses raw RFC 5322 / MIME emails (`src/lib/mime-parser.ts`), enforces a sender allowlist (`ALLOWED_EMAIL_ADDRESSES`) plus SPF/DKIM/DMARC `Authentication-Results` checks, ingests inline `cid:` and attached images directly into R2, sanitizes HTML, stores a 24-hour draft in D1, and sends a verification link via Cloudflare Email Sending (`EMAIL`).
- **Multi-Format Syndication Feeds:** Serves RSS 2.0 (`/rss`), Atom 1.0 (`/feed.xml`), and JSON Feed 1.1 (`/feed.json`) with edge caching and WebSub hub notifications (`/websub`).
- **Fediverse / ActivityPub Federation:** Full WebFinger (`/.well-known/webfinger`), Actor document (`/actor`), signed inbox/outbox (`/inbox`, `/outbox`), followers/following collections, HTTP Signatures verification/signing, ActivityPub content negotiation on `/` and `/post/:slug`, and federated reply display.
- **Bluesky / AT Protocol Auto-Syndication:** Automatically posts newly published entries to Bluesky when `ATPROTO_HANDLE` and `ATPROTO_PASSWORD` are configured, recording outcomes in `syndication_logs_v1`.
- **Admin Studio (`/admin`):** Server-rendered dashboard with post editor, pending draft approval, R2 image uploader/manager, blog configuration editor, and federation/syndication log viewer.
- **Hardened Admin Auth:** Timing-safe password authentication with HMAC-signed `HttpOnly` session cookies (`ADMIN_PASSWORD` for full admin, optional `UPLOAD_PASSWORD` for uploader role) plus optional Cloudflare Access JWT verification (`CF_ACCESS_TEAM_DOMAIN` + `CF_ACCESS_AUD`).

## Architecture & Cloudflare Bindings

The Worker entrypoint (`src/index.ts`) exports both `fetch` (Hono HTTP app) and `email` (`handleInboundEmail`) handlers.

| Resource | Binding | Configuration | Purpose |
| --- | --- | --- | --- |
| **Cloudflare D1** | `DB` | `postherous-db` (`migrations/0001_initial.sql`) | Stores posts, drafts, email verifications, WebSub subscriptions, ActivityPub followers & activities, image metadata, blog config, and syndication logs (9 tables) |
| **Cloudflare R2** | `IMAGES_BUCKET` | `postherous-images` | Stores email-ingested and uploaded blog images (`images/<filename>`) served at `/images/:filename` |
| **Static Assets** | `ASSETS` | `./public` | Serves static assets (`styles.css`, `admin.js`) |
| **Email Sending** | `EMAIL` | `send_email` | Sends 24-hour post verification emails to allowed authors |
| **Email Routing** | `email()` handler | Configured on zone (`posthero.us`) | Receives inbound emails and triggers draft creation |
| **Custom Domain** | — | `posthero.us` (`custom_domain: true`) | Production domain routing |
| **Observability** | — | `observability.logs` | Structured JSON request and email processing logs |

### Project Structure

```text
├── migrations/0001_initial.sql # D1 schema (9 tables + indexes)
├── public/                     # Static assets (styles.css, admin.js)
├── src/
│   ├── index.ts                # Hono router + Worker { fetch, email } export
│   ├── types.ts                # WorkerEnv & domain models
│   ├── db/queries.ts           # D1 queries for posts, drafts, images, federation, config
│   ├── lib/                    # Auth, HTML sanitizer, MIME parser, utilities
│   ├── services/               # Email, R2 images, feeds, WebSub, ActivityPub, HTTP sigs, Bluesky
│   └── views/                  # Server-rendered blog & Admin Studio HTML views
└── test/                       # Vitest unit & route tests
```

## HTTP Routes & API Reference

### Public Blog, Feeds & Media

| Method | Route | Description |
| --- | --- | --- |
| `GET` | `/` | Paginated blog homepage (or ActivityPub Actor JSON with `Accept: application/activity+json`) |
| `GET` | `/post/:slug` | Single blog post with replies & prev/next links (supports ActivityPub Note content negotiation) |
| `GET` | `/post/:slug/replies` | ActivityStreams `OrderedCollection` of federated replies |
| `GET` | `/search?q=...` | Full-text post search page |
| `GET` | `/archive`, `/archive/:year`, `/archive/:year/:month` | Chronological archive views |
| `GET` | `/rss`, `/feed.xml`, `/feed.json` | RSS 2.0, Atom 1.0, and JSON Feed 1.1 feeds (10-minute cache) |
| `GET` | `/images/:filename` | Streams image directly from R2 (`IMAGES_BUCKET`) |
| `GET` | `/verify-email?token=...` | Verifies an inbound email draft token, publishes the post, and triggers background syndication |
| `GET` | `/health` | Health check JSON (`{ status: "ok", service: "postherous", timestamp }`) |

### Federation & WebSub

| Method | Route | Description |
| --- | --- | --- |
| `GET` | `/.well-known/webfinger?resource=...` | WebFinger JRD discovery |
| `GET` | `/actor` | ActivityPub Actor JSON or human-readable profile page |
| `POST` | `/inbox` | ActivityPub inbox with HTTP Signature verification (`Follow`, `Undo`, `Create`, `Like`, `Announce`) |
| `GET` | `/outbox`, `/followers`, `/following` | ActivityStreams collections |
| `GET` | `/followers-list` | Human-readable followers directory |
| `GET` | `/websub` | WebSub subscription & verification endpoint (`hub.mode`, `hub.callback`, `hub.topic`) |

### Public Read & Protected Admin APIs

| Method | Route | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/api/posts`, `/api/posts/:slug` | Public | List posts (`?limit=&offset=`) or read a single post + activity counts |
| `GET` | `/api/posts/:slug/activities`, `/api/posts/:slug/images` | Public | Post federation activities and attached images |
| `GET` | `/api/followers`, `/api/search?q=...` | Public | Active ActivityPub followers and JSON search results |
| `GET`/`POST` | `/admin/login`, `/admin/logout` | Public | Browser login/logout views and form handlers |
| `POST` | `/api/auth/login`, `/api/auth/logout` | Public | JSON login (`{ password }`) and logout endpoints |
| `GET` | `/admin`, `/edit`, `/upload`, `/config` | Session / CF Access | Admin Studio tabs |
| `POST` | `/api/posts` | `admin` | Create and optionally syndicate a post |
| `PUT`/`DELETE` | `/api/posts/:slug` | `admin` | Edit or delete a post |
| `DELETE` | `/api/posts/author/:email` | `admin` | Bulk-delete posts by author email |
| `POST`/`DELETE` | `/api/drafts/:id/publish`, `/api/drafts/:id` | `admin` | Publish or discard a pending email draft |
| `GET`/`POST` | `/api/config` | `admin` | Read or update blog configuration in D1 |
| `GET`/`POST`/`DELETE` | `/api/images`, `/api/images/upload`, `/api/images/user/:email`, `/api/images/:filename` | `admin` or `uploader` | Manage R2 images (multipart `image`, `altText`, `postSlug`) |
| `GET` | `/api/admin/overview` | `admin` | Pending drafts, followers, and recent syndication logs |

### Examples

```bash
# Health check
curl https://posthero.us/health

# Fetch recent posts as JSON
curl "https://posthero.us/api/posts?limit=5"

# Query WebFinger for the ActivityPub actor
curl "https://posthero.us/.well-known/webfinger?resource=acct:blog@posthero.us"

# Fetch RSS feed
curl https://posthero.us/rss
```

## Configuration

### Worker Secrets

Configure via `npx wrangler secret put <NAME>` (or `.dev.vars` locally):

| Secret | Required | Purpose |
| --- | --- | --- |
| `ADMIN_PASSWORD` | Yes | Password for Admin Studio (`admin` role) |
| `ALLOWED_EMAIL_ADDRESSES` | Yes (for email posting) | Comma-separated allowlist of sender addresses permitted to publish via email |
| `BASE_URL` | Recommended | Canonical blog origin (e.g. `https://posthero.us`) |
| `UPLOAD_PASSWORD` | Optional | Separate password granting `uploader` image-management role |
| `SESSION_SECRET` | Optional | Dedicated HMAC key for session cookies (falls back to `ADMIN_PASSWORD`) |
| `ACTIVITYPUB_DOMAIN` | Optional | Domain used for WebFinger / ActivityPub handles (defaults to `BASE_URL` host) |
| `ACTIVITYPUB_PUBLIC_KEY` | Optional | RSA public key PEM for ActivityPub Actor & HTTP Signatures |
| `ACTIVITYPUB_PRIVATE_KEY` | Optional | RSA private key PEM for signing outbound ActivityPub deliveries |
| `ATPROTO_HANDLE` | Optional | Bluesky handle for auto-syndication |
| `ATPROTO_PASSWORD` | Optional | Bluesky app password |
| `WEBSUB_HUB_URL` | Optional | WebSub hub URL advertised in RSS/Atom feeds and pinged on publish |
| `FROM_EMAIL` | Optional | Sender address for verification emails (defaults to `blog@<domain>`) |
| `CF_ACCESS_TEAM_DOMAIN` | Optional | Cloudflare Access team domain for zero-trust admin JWT auth |
| `CF_ACCESS_AUD` | Optional | Cloudflare Access Audience (AUD) tag |

## Local Development, Testing & Deployment

### Setup & Local Development

```bash
npm install

# Apply D1 schema locally
npx wrangler d1 migrations apply postherous-db --local

# Start local Vite + Cloudflare Workers dev server
npm run dev
```

### Testing & Typechecking

```bash
npm run typecheck    # TypeScript check (tsc --noEmit)
npm test             # Run Vitest suite (auth, sanitizer, MIME parser, HTTP signatures, routes)
npm run cf-typegen   # Generate Wrangler types
```

### Deployment

If deploying to your own Cloudflare account:
1. Create a D1 database (`npx wrangler d1 create postherous-db`) and R2 bucket (`npx wrangler r2 bucket create postherous-images`), updating `wrangler.jsonc`.
2. Enable Cloudflare Email Routing on your zone and route your posting alias (e.g. `post@yourdomain.com`) to the Worker.
3. Enable Cloudflare Email Sending on your zone for the `EMAIL` `send_email` binding.
4. Set required secrets with `npx wrangler secret put ...`, apply migrations, and deploy:

```bash
npx wrangler d1 migrations apply postherous-db --remote
npm run deploy
```
