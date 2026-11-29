import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Webmention, WorkerEnv } from "../src/types.ts";
import { app } from "../src/index.ts";
import { createCsrfToken, createSessionToken, SESSION_COOKIE_NAME } from "../src/lib/auth.ts";

function createTestEnv(overrides: Partial<WorkerEnv> = {}) {
  const posts = [
    {
      id: 1,
      title: "Hello Cloudflare",
      slug: "hello-cloudflare",
      content:
        '<h2>Intro</h2><p>Migrated with <strong>clean HTML</strong> and <a href="/archive">archive</a>.</p><p><img src="posthero.us/images/logo.png" alt="Logo"></p><pre><code>const x = 1;</code></pre><ul><li>First</li><li>Second</li></ul>',
      content_type: "html",
      author_email: "paul@example.com",
      author_name: "Paul Kinlan",
      published_at: "2025-07-15T12:00:00.000Z",
      created_at: "2025-07-15T12:00:00.000Z",
      updated_at: "2025-07-15T12:00:00.000Z",
    },
  ];
  const drafts: Array<Record<string, any>> = [];
  const verifications: Array<Record<string, any>> = [];
  const webmentions: Webmention[] = [];
  const syndicationLogs: Array<Record<string, any>> = [];
  const configRows = [
    { config_key: "blog_title", config_value: "Paul's Email Blog" },
    { config_key: "blog_description", config_value: "Notes on the open web" },
    { config_key: "author_name", config_value: "Paul Kinlan" },
    { config_key: "posts_per_page", config_value: "10" },
  ];

  let wmNextId = 1;

  const db = {
    prepare(sql: string) {
      let bound: any[] = [];
      const stmt = {
        bind(...args: any[]) {
          bound = args;
          return stmt;
        },
        async first<T>() {
          const res = await stmt.all<T>();
          return res.results[0] ?? null;
        },
        async all<T>() {
          const s = sql.replace(/\s+/g, " ").trim();
          if (s.startsWith("SELECT * FROM blog_config_v1")) {
            return { results: configRows as unknown as T[] };
          }
          if (s.startsWith("SELECT * FROM blog_posts_v1 WHERE slug = ?")) {
            return { results: posts.filter((p) => p.slug === bound[0]) as unknown as T[] };
          }
          if (s.startsWith("SELECT COUNT(*) AS count FROM blog_posts_v1")) {
            return { results: [{ count: posts.length }] as unknown as T[] };
          }
          if (s.startsWith("SELECT * FROM blog_posts_v1 ORDER BY")) {
            return {
              results: posts.slice(bound[1] ?? 0, (bound[1] ?? 0) + (bound[0] ?? 50)) as unknown as T[],
            };
          }
          if (s.startsWith("SELECT 1 AS found FROM blog_posts_v1")) {
            return {
              results: posts.some((p) => p.slug === bound[0]) ? ([{ found: 1 }] as unknown as T[]) : [],
            };
          }
          if (s.startsWith("SELECT 1 AS found FROM draft_posts_v1")) {
            return {
              results: drafts.some((d) => d.slug === bound[0]) ? ([{ found: 1 }] as unknown as T[]) : [],
            };
          }
          if (s.startsWith("SELECT * FROM draft_posts_v1 WHERE verification_token = ?")) {
            return { results: drafts.filter((d) => d.verification_token === bound[0]) as unknown as T[] };
          }
          if (s.startsWith("SELECT * FROM draft_posts_v1 WHERE id = ?")) {
            return { results: drafts.filter((d) => d.id === bound[0]) as unknown as T[] };
          }
          if (s.startsWith("SELECT * FROM draft_posts_v1 WHERE expires_at >=")) {
            return { results: drafts as unknown as T[] };
          }
          if (s.startsWith("SELECT * FROM email_verifications_v1 WHERE token = ?")) {
            return { results: verifications.filter((v) => v.token === bound[0]) as unknown as T[] };
          }
          if (s.startsWith("SELECT * FROM webmentions WHERE source_url = ? AND target_url = ?")) {
            return {
              results: webmentions.filter(
                (w) => w.source_url === bound[0] && w.target_url === bound[1],
              ) as unknown as T[],
            };
          }
          if (s.startsWith("SELECT * FROM webmentions WHERE post_slug = ? AND status = 'approved'")) {
            return {
              results: webmentions.filter(
                (w) => w.post_slug === bound[0] && w.status === "approved",
              ) as unknown as T[],
            };
          }
          if (s.startsWith("SELECT * FROM webmentions WHERE id = ?")) {
            return { results: webmentions.filter((w) => w.id === bound[0]) as unknown as T[] };
          }
          if (s.startsWith("SELECT * FROM webmentions ORDER BY")) {
            return { results: [...webmentions] as unknown as T[] };
          }
          if (s.startsWith("SELECT * FROM syndication_logs_v1")) {
            return { results: syndicationLogs as unknown as T[] };
          }
          return { results: [] as T[] };
        },
        async run() {
          const s = sql.replace(/\s+/g, " ").trim();
          if (s.startsWith("INSERT INTO blog_posts_v1")) {
            posts.unshift({
              id: posts.length + 1,
              title: bound[0],
              slug: bound[1],
              content: bound[2],
              content_type: bound[3],
              author_email: bound[4],
              author_name: bound[5],
              published_at: bound[6],
              created_at: bound[7],
              updated_at: bound[8],
            });
            return { meta: { changes: 1 } };
          }
          if (s.startsWith("DELETE FROM email_verifications_v1 WHERE draft_post_id = ?")) {
            return { meta: { changes: 1 } };
          }
          if (s.startsWith("DELETE FROM draft_posts_v1 WHERE id = ?")) {
            const idx = drafts.findIndex((d) => d.id === bound[0]);
            if (idx !== -1) drafts.splice(idx, 1);
            return { meta: { changes: idx !== -1 ? 1 : 0 } };
          }
          if (s.startsWith("UPDATE email_verifications_v1 SET verified_at")) {
            const v = verifications.find((item) => item.token === bound[0]);
            if (v) v.verified_at = new Date().toISOString();
            return { meta: { changes: v ? 1 : 0 } };
          }
          if (s.startsWith("INSERT INTO webmentions")) {
            const existing = webmentions.find(
              (w) => w.source_url === bound[0] && w.target_url === bound[1],
            );
            if (existing) {
              existing.post_slug = bound[2];
              existing.status = "pending";
              existing.author_name = bound[3];
              existing.excerpt = bound[4];
              existing.verified_at = bound[5];
            } else {
              webmentions.push({
                id: wmNextId++,
                source_url: bound[0],
                target_url: bound[1],
                post_slug: bound[2],
                status: "pending",
                author_name: bound[3],
                excerpt: bound[4],
                created_at: new Date().toISOString(),
                verified_at: bound[5],
              });
            }
            return { meta: { changes: 1 } };
          }
          if (s.startsWith("UPDATE webmentions SET status = ? WHERE id = ?")) {
            const wm = webmentions.find((w) => w.id === bound[1]);
            if (!wm) return { meta: { changes: 0 } };
            wm.status = bound[0];
            return { meta: { changes: 1 } };
          }
          if (s.startsWith("DELETE FROM webmentions WHERE id = ?")) {
            const idx = webmentions.findIndex((w) => w.id === bound[0]);
            if (idx === -1) return { meta: { changes: 0 } };
            webmentions.splice(idx, 1);
            return { meta: { changes: 1 } };
          }
          if (s.startsWith("INSERT INTO syndication_logs_v1")) {
            syndicationLogs.push({
              post_slug: bound[0],
              service: bound[1],
              target: bound[2],
              status: bound[3],
              detail: bound[4],
            });
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 1 } };
        },
      };
      return stmt;
    },
  } as unknown as D1Database;

  const env: WorkerEnv = {
    DB: db,
    IMAGES_BUCKET: {
      async get() {
        return null;
      },
      async put() {},
      async delete() {},
    } as unknown as R2Bucket,
    ADMIN_PASSWORD: "admin-test-password",
    BASE_URL: "https://posthero.us",
    ACTIVITYPUB_DOMAIN: "posthero.us",
    ALLOWED_EMAIL_ADDRESSES: "paul@example.com",
    ...overrides,
  };

  return { env, posts, drafts, verifications, webmentions, syndicationLogs };
}

describe("Wave M3 Indie Publishing upgrades", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  describe("GET /.well-known/atproto-did", () => {
    it("returns 404 when unset or invalid, and 200 text/plain with cache header when configured", async () => {
      const { env: unsetEnv } = createTestEnv();
      const resUnset = await app.fetch(new Request("https://posthero.us/.well-known/atproto-did"), unsetEnv);
      expect(resUnset.status).toBe(404);

      const { env: badEnv } = createTestEnv({ ATPROTO_DID: "not-a-valid-did\n<script>" });
      const resBad = await app.fetch(new Request("https://posthero.us/.well-known/atproto-did"), badEnv);
      expect(resBad.status).toBe(404);

      const { env: goodEnv } = createTestEnv({ ATPROTO_DID: "  did:plc:z72i7hdynmk6r22z27h6tvur  " });
      const resOk = await app.fetch(new Request("https://posthero.us/.well-known/atproto-did"), goodEnv);
      expect(resOk.status).toBe(200);
      expect(resOk.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(resOk.headers.get("cache-control")).toBe("public, max-age=3600");
      expect(await resOk.text()).toBe("did:plc:z72i7hdynmk6r22z27h6tvur");
    });
  });

  describe("W3C Webmention receiver, discovery, moderation & XSS-safe rendering", () => {
    it("advertises webmention <link> in HTML head and Link header on post pages", async () => {
      const { env } = createTestEnv();
      const homeRes = await app.fetch(new Request("https://posthero.us/"), env);
      expect(homeRes.status).toBe(200);
      expect(await homeRes.text()).toContain('<link rel="webmention" href="https://posthero.us/webmention">');

      const postRes = await app.fetch(new Request("https://posthero.us/post/hello-cloudflare"), env);
      expect(postRes.status).toBe(200);
      const linkHeader = postRes.headers.get("link") || "";
      expect(linkHeader).toContain('<https://posthero.us/webmention>; rel="webmention"');
      expect(postRes.headers.get("vary")).toContain("Accept");
      expect(await postRes.text()).toContain('<link rel="webmention" href="https://posthero.us/webmention">');
    });

    it("rejects invalid parameters, non-post targets, and SSRF source URLs without fetching", async () => {
      const { env } = createTestEnv();
      const fetchSpy = vi.fn();
      globalThis.fetch = fetchSpy as unknown as typeof fetch;

      const sendWm = (source: string, target: string) =>
        app.fetch(
          new Request("https://posthero.us/webmention", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ source, target }).toString(),
          }),
          env,
        );

      expect((await sendWm("", "https://posthero.us/post/hello-cloudflare")).status).toBe(400);
      expect(
        (await sendWm("https://posthero.us/post/hello-cloudflare", "https://posthero.us/post/hello-cloudflare"))
          .status,
      ).toBe(400);
      expect((await sendWm("https://sender.example/note", "https://evil.example/post/hello-cloudflare")).status).toBe(
        400,
      );
      expect((await sendWm("https://sender.example/note", "https://posthero.us/post/does-not-exist")).status).toBe(
        400,
      );

      // Strict SSRF rejections
      for (const badSource of [
        "http://127.0.0.1/note",
        "http://169.254.169.254/latest/meta-data/",
        "http://[::1]/note",
        "http://user:pass@sender.example/note",
        "http://service.internal/note",
      ]) {
        const res = await sendWm(badSource, "https://posthero.us/post/hello-cloudflare");
        expect(res.status).toBe(400);
      }

      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("blocks redirects to private IPs and verifies source actually links to target", async () => {
      const { env } = createTestEnv();

      globalThis.fetch = vi.fn(async () => {
        return new Response(null, {
          status: 302,
          headers: { Location: "http://127.0.0.1/admin" },
        });
      }) as unknown as typeof fetch;

      const redirectRes = await app.fetch(
        new Request("https://posthero.us/webmention", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            source: "https://sender.example/redirect",
            target: "https://posthero.us/post/hello-cloudflare",
          }).toString(),
        }),
        env,
      );
      expect(redirectRes.status).toBe(400);

      // Source does not link to target
      globalThis.fetch = vi.fn(async () => {
        return new Response("<html><body><p>Unrelated page</p></body></html>", {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }) as unknown as typeof fetch;

      const noLinkRes = await app.fetch(
        new Request("https://posthero.us/webmention", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            source: "https://sender.example/no-link",
            target: "https://posthero.us/post/hello-cloudflare",
          }).toString(),
        }),
        env,
      );
      expect(noLinkRes.status).toBe(400);
      expect((await noLinkRes.json() as { error: string }).error).toContain("does not contain a link");
    });

    it("verifies valid source link, sanitizes metadata to plain text, moderates via /admin, and renders XSS-safely", async () => {
      const { env, webmentions } = createTestEnv();

      globalThis.fetch = vi.fn(async () => {
        return new Response(
          `<!DOCTYPE html>
          <html>
            <head><title>Reply</title></head>
            <body>
              <article class="h-entry">
                <a class="p-author h-card" href="https://alice.example">Alice <script>alert(1)</script></a>
                <div class="e-content">
                  Great post on <a href="https://posthero.us/post/hello-cloudflare">Hello Cloudflare</a>!
                  <img src="x" onerror="alert('xss')">
                </div>
              </article>
            </body>
          </html>`,
          { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } },
        );
      }) as unknown as typeof fetch;

      const wmRes = await app.fetch(
        new Request("https://posthero.us/webmention", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            source: "https://alice.example/notes/1",
            target: "https://posthero.us/post/hello-cloudflare",
          }).toString(),
        }),
        env,
      );

      expect(wmRes.status).toBe(202);
      expect(webmentions).toHaveLength(1);
      expect(webmentions[0].status).toBe("pending");
      expect(webmentions[0].author_name).toBe("Alice");
      expect(webmentions[0].excerpt).toContain("Great post on Hello Cloudflare!");
      expect(webmentions[0].excerpt).not.toContain("<");
      expect(webmentions[0].excerpt).not.toContain("onerror");

      // Pending webmention is NOT rendered publicly yet
      const preApproveHtml = await (
        await app.fetch(new Request("https://posthero.us/post/hello-cloudflare"), env)
      ).text();
      expect(preApproveHtml).not.toContain("Great post on Hello Cloudflare!");

      // Unauthenticated moderation is rejected
      expect(
        (
          await app.fetch(
            new Request("https://posthero.us/api/webmentions/1/approve", { method: "POST" }),
            env,
          )
        ).status,
      ).toBe(401);

      const sessionToken = await createSessionToken({ sub: "admin", role: "admin" }, env);
      const sessionObj = { sub: "admin", role: "admin" as const, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 };
      const csrfSecretToken = await createCsrfToken(sessionObj, env);

      // Admin studio renders webmentions tab and CSRF token
      const adminRes = await app.fetch(
        new Request("https://posthero.us/admin?tab=webmentions", {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionToken)}` },
        }),
        env,
      );
      expect(adminRes.status).toBe(200);
      const adminHtml = await adminRes.text();
      expect(adminHtml).toContain("Webmentions Moderation (1)");
      expect(adminHtml).toContain("data-approve-webmention=\"1\"");

      // Extract actual CSRF token rendered on page
      const csrfMatch = adminHtml.match(/data-csrf-token="([^"]+)"/);
      expect(csrfMatch).not.toBeNull();
      const pageCsrf = csrfMatch![1];
      expect(pageCsrf.length).toBeGreaterThan(10);
      expect(csrfSecretToken.length).toBeGreaterThan(10);

      // Cross-origin CSRF attack is blocked (403)
      const csrfFailRes = await app.fetch(
        new Request("https://posthero.us/api/webmentions/1/approve", {
          method: "POST",
          headers: {
            cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionToken)}`,
            Origin: "https://evil.attacker",
          },
        }),
        env,
      );
      expect(csrfFailRes.status).toBe(403);

      // Invalid X-CSRF-Token is blocked (403)
      const badTokenRes = await app.fetch(
        new Request("https://posthero.us/api/webmentions/1/approve", {
          method: "POST",
          headers: {
            cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionToken)}`,
            "X-CSRF-Token": "forged-token",
          },
        }),
        env,
      );
      expect(badTokenRes.status).toBe(403);

      // Legitimate approve with CSRF token succeeds
      const approveRes = await app.fetch(
        new Request("https://posthero.us/api/webmentions/1/approve", {
          method: "POST",
          headers: {
            cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionToken)}`,
            Origin: "https://posthero.us",
            "X-CSRF-Token": pageCsrf,
          },
        }),
        env,
      );
      expect(approveRes.status).toBe(200);
      expect(webmentions[0].status).toBe("approved");

      // Inject dangerous characters directly into stored row to verify XSS-safe rendering
      webmentions[0].author_name = 'Alice <img src=x onerror=alert(1)>';
      webmentions[0].excerpt = 'Hello <script>evil()</script> & "friends"';

      const postHtml = await (
        await app.fetch(new Request("https://posthero.us/post/hello-cloudflare"), env)
      ).text();
      expect(postHtml).toContain("Webmentions (1)");
      expect(postHtml).toContain('href="https://alice.example/notes/1"');
      expect(postHtml).toContain("Alice &lt;img src=x onerror=alert(1)&gt;");
      expect(postHtml).toContain("Hello &lt;script&gt;evil()&lt;/script&gt; &amp; &quot;friends&quot;");
      expect(postHtml).not.toContain("<script>evil()</script>");

      // Reject removes from post page
      const rejectRes = await app.fetch(
        new Request("https://posthero.us/api/webmentions/1/reject", {
          method: "POST",
          headers: {
            cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionToken)}`,
            "X-CSRF-Token": pageCsrf,
          },
        }),
        env,
      );
      expect(rejectRes.status).toBe(200);
      const afterRejectHtml = await (
        await app.fetch(new Request("https://posthero.us/post/hello-cloudflare"), env)
      ).text();
      expect(afterRejectHtml).not.toContain("Webmentions (1)");

      // Delete removes row completely
      const deleteRes = await app.fetch(
        new Request("https://posthero.us/api/webmentions/1", {
          method: "DELETE",
          headers: {
            cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionToken)}`,
            "X-CSRF-Token": pageCsrf,
          },
        }),
        env,
      );
      expect(deleteRes.status).toBe(200);
      expect(webmentions).toHaveLength(0);
    });
  });

  describe("Agent-readable surface (/llms.txt, .md, Accept: text/markdown)", () => {
    it("serves /llms.txt directory with site metadata, feeds, webmention endpoint, and .md links", async () => {
      const { env } = createTestEnv();
      const res = await app.fetch(new Request("https://posthero.us/llms.txt"), env);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");

      const body = await res.text();
      expect(body).toContain("# Paul's Email Blog");
      expect(body).toContain("> Notes on the open web");
      expect(body).toContain("https://posthero.us/rss");
      expect(body).toContain("https://posthero.us/feed.xml");
      expect(body).toContain("https://posthero.us/webmention");
      expect(body).toContain("[Hello Cloudflare](https://posthero.us/post/hello-cloudflare.md)");
    });

    it("serves clean Markdown with YAML frontmatter via .md suffix and Accept: text/markdown negotiation", async () => {
      const { env } = createTestEnv();

      const mdExtRes = await app.fetch(new Request("https://posthero.us/post/hello-cloudflare.md"), env);
      expect(mdExtRes.status).toBe(200);
      expect(mdExtRes.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
      expect(mdExtRes.headers.get("vary")).toContain("Accept");

      const mdBody = await mdExtRes.text();
      expect(mdBody).toContain('title: "Hello Cloudflare"');
      expect(mdBody).toContain('date: "2025-07-15T12:00:00.000Z"');
      expect(mdBody).toContain('url: "https://posthero.us/post/hello-cloudflare"');
      expect(mdBody).toContain("# Hello Cloudflare");
      expect(mdBody).toContain("## Intro");
      expect(mdBody).toContain("**clean HTML**");
      expect(mdBody).toContain("[archive](https://posthero.us/archive)");
      expect(mdBody).toContain("![Logo](https://posthero.us/images/logo.png)");
      expect(mdBody).toContain("```\nconst x = 1;\n```");
      expect(mdBody).toContain("- First\n- Second");

      // Content negotiation via Accept: text/markdown
      const negRes = await app.fetch(
        new Request("https://posthero.us/post/hello-cloudflare", {
          headers: { Accept: "text/markdown, text/html;q=0.8" },
        }),
        env,
      );
      expect(negRes.status).toBe(200);
      expect(negRes.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
      expect(negRes.headers.get("vary")).toContain("Accept");
      expect(await negRes.text()).toBe(mdBody);

      // Missing post in markdown mode returns 404 markdown
      const missingRes = await app.fetch(new Request("https://posthero.us/post/missing-slug.md"), env);
      expect(missingRes.status).toBe(404);
      expect(missingRes.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    });
  });

  describe("AUDIO_FEED_WEBHOOK_URL publish dispatch", () => {
    it("dispatches async webhook via ctx.waitUntil with Bearer secret on post publish", async () => {
      const { env, syndicationLogs } = createTestEnv({
        AUDIO_FEED_WEBHOOK_URL: "https://audio.example.com/hooks/publish",
        AUDIO_FEED_WEBHOOK_SECRET: "super-secret-token",
      });

      const fetchedCalls: Array<{ url: string; init?: RequestInit }> = [];
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        fetchedCalls.push({ url: String(input), init });
        return new Response(JSON.stringify({ ok: true }), { status: 202 });
      }) as unknown as typeof fetch;

      const waitUntilPromises: Promise<unknown>[] = [];
      const mockCtx = {
        waitUntil(p: Promise<unknown>) {
          waitUntilPromises.push(p);
        },
        passThroughOnException() {},
      } as unknown as ExecutionContext;

      const sessionToken = await createSessionToken({ sub: "admin", role: "admin" }, env);
      const createRes = await app.fetch(
        new Request("https://posthero.us/api/posts", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionToken)}`,
          },
          body: JSON.stringify({
            title: "Audio Episode Post",
            content: "<p>Listen to this post.</p>",
          }),
        }),
        env,
        mockCtx,
      );

      expect(createRes.status).toBe(201);
      expect(waitUntilPromises.length).toBeGreaterThan(0);
      await Promise.all(waitUntilPromises);

      expect(fetchedCalls).toHaveLength(1);
      expect(fetchedCalls[0].url).toBe("https://audio.example.com/hooks/publish");
      expect(fetchedCalls[0].init?.method).toBe("POST");
      const headers = fetchedCalls[0].init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer super-secret-token");
      const payload = JSON.parse(String(fetchedCalls[0].init?.body));
      expect(payload).toMatchObject({
        event: "post.published",
        title: "Audio Episode Post",
        slug: "audio-episode-post",
        url: "https://posthero.us/post/audio-episode-post",
      });
      expect(typeof payload.publishedAt).toBe("string");

      expect(
        syndicationLogs.some((l) => l.service === "audio-webhook" && l.status === "success"),
      ).toBe(true);
    });

    it("blocks SSRF webhook URLs without making network calls and never blocks post publishing", async () => {
      const { env, syndicationLogs } = createTestEnv({
        AUDIO_FEED_WEBHOOK_URL: "http://127.0.0.1:8080/internal-hook",
        AUDIO_FEED_WEBHOOK_SECRET: "do-not-leak",
      });

      const fetchSpy = vi.fn();
      globalThis.fetch = fetchSpy as unknown as typeof fetch;

      const waitUntilPromises: Promise<unknown>[] = [];
      const mockCtx = {
        waitUntil(p: Promise<unknown>) {
          waitUntilPromises.push(p);
        },
        passThroughOnException() {},
      } as unknown as ExecutionContext;

      const sessionToken = await createSessionToken({ sub: "admin", role: "admin" }, env);
      const createRes = await app.fetch(
        new Request("https://posthero.us/api/posts", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionToken)}`,
          },
          body: JSON.stringify({
            title: "Safe Publish Even With Bad Webhook",
            content: "<p>Still publishes.</p>",
          }),
        }),
        env,
        mockCtx,
      );

      expect(createRes.status).toBe(201);
      await Promise.all(waitUntilPromises);

      expect(fetchSpy).not.toHaveBeenCalled();
      const failedLog = syndicationLogs.find(
        (l) => l.service === "audio-webhook" && l.status === "failed",
      );
      expect(failedLog).toBeDefined();
      expect(String(failedLog?.detail || "")).not.toContain("do-not-leak");
    });
  });
});
