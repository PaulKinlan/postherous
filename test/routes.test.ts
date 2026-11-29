import { beforeEach, describe, expect, it } from "vitest";
import type { WorkerEnv } from "../src/types.ts";
import worker, { app } from "../src/index.ts";
import { createSessionToken, SESSION_COOKIE_NAME } from "../src/lib/auth.ts";
import { hasAcceptableEmailAuth, isEmailAllowed } from "../src/services/email.ts";

/**
 * Minimal in-memory D1 + R2 test harness for route and email handler integration tests.
 */
function createMockEnv() {
  const posts = [
    {
      id: 1,
      title: "Hello Cloudflare",
      slug: "hello-cloudflare",
      content: '<p>Migrated from Val Town with <img src="posthero.us/images/logo.png"></p>',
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
  const followers = [
    {
      id: 1,
      actor_id: "https://mastodon.social/users/alice",
      actor_username: "alice",
      actor_display_name: "Alice",
      actor_domain: "mastodon.social",
      actor_inbox: "https://mastodon.social/users/alice/inbox",
      actor_shared_inbox: "https://mastodon.social/inbox",
      actor_icon_url: null,
      followed_at: "2025-07-11T10:00:00Z",
      last_activity_at: null,
      is_active: 1,
    },
  ];
  const activities: Array<Record<string, any>> = [];
  const images = [
    {
      id: 1,
      filename: "logo.png",
      original_filename: "logo.png",
      mime_type: "image/png",
      file_size: 4,
      width: null,
      height: null,
      alt_text: "Logo",
      post_slug: "hello-cloudflare",
      uploaded_by_email: "paul@example.com",
      blob_key: "images/logo.png",
      created_at: "2025-07-15T12:00:00Z",
    },
  ];
  const configRows = [
    { config_key: "blog_title", config_value: "Paul's Email Blog" },
    { config_key: "author_name", config_value: "Paul Kinlan" },
    { config_key: "posts_per_page", config_value: "10" },
  ];
  const syndicationLogs: Array<Record<string, any>> = [];

  const r2Map = new Map<string, { bytes: Uint8Array; contentType: string }>([
    ["images/logo.png", { bytes: new Uint8Array([137, 80, 78, 71]), contentType: "image/png" }],
  ]);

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
          if (s.startsWith("SELECT * FROM blog_config_v1")) return { results: configRows as unknown as T[] };
          if (s.startsWith("SELECT * FROM blog_posts_v1 WHERE slug = ?")) {
            return { results: posts.filter((p) => p.slug === bound[0]) as unknown as T[] };
          }
          if (s.startsWith("SELECT COUNT(*) AS count FROM blog_posts_v1")) {
            return { results: [{ count: posts.length }] as unknown as T[] };
          }
          if (s.startsWith("SELECT * FROM blog_posts_v1 ORDER BY")) {
            return { results: posts.slice(bound[1] ?? 0, (bound[1] ?? 0) + (bound[0] ?? 50)) as unknown as T[] };
          }
          if (s.startsWith("SELECT *, (") && s.includes("FROM blog_posts_v1 WHERE")) {
            const pattern = String(bound[1] || "").replace(/%/g, "").toLowerCase();
            return {
              results: posts.filter(
                (p) => p.title.toLowerCase().includes(pattern) || p.content.toLowerCase().includes(pattern),
              ) as unknown as T[],
            };
          }
          if (s.startsWith("SELECT substr(published_at")) {
            return { results: [{ year: "2025", month: "07", count: posts.length }] as unknown as T[] };
          }
          if (s.startsWith("SELECT * FROM blog_posts_v1 WHERE published_at LIKE")) {
            const prefix = String(bound[0]).replace("%", "");
            return { results: posts.filter((p) => p.published_at.startsWith(prefix)) as unknown as T[] };
          }
          if (s.startsWith("SELECT slug, title FROM blog_posts_v1")) {
            return { results: [] as T[] };
          }
          if (s.startsWith("SELECT 1 AS found FROM blog_posts_v1")) {
            return { results: posts.some((p) => p.slug === bound[0]) ? ([{ found: 1 }] as unknown as T[]) : [] };
          }
          if (s.startsWith("SELECT 1 AS found FROM draft_posts_v1")) {
            return { results: drafts.some((d) => d.slug === bound[0]) ? ([{ found: 1 }] as unknown as T[]) : [] };
          }
          if (s.startsWith("SELECT * FROM draft_posts_v1 WHERE verification_token = ?")) {
            return { results: drafts.filter((d) => d.verification_token === bound[0]) as unknown as T[] };
          }
          if (s.startsWith("SELECT * FROM draft_posts_v1 WHERE expires_at >=")) {
            return { results: drafts as unknown as T[] };
          }
          if (s.startsWith("SELECT * FROM activitypub_followers_v1 WHERE is_active = 1")) {
            return { results: followers.filter((f) => f.is_active === 1) as unknown as T[] };
          }
          if (s.startsWith("SELECT * FROM activitypub_followers_v1 ORDER BY")) {
            return { results: followers as unknown as T[] };
          }
          if (s.startsWith("SELECT COUNT(*) AS count FROM activitypub_followers_v1")) {
            return { results: [{ count: followers.filter((f) => f.is_active === 1).length }] as unknown as T[] };
          }
          if (s.startsWith("SELECT 1 AS found FROM activitypub_activities_v1")) {
            return { results: activities.some((a) => a.activity_id === bound[0]) ? ([{ found: 1 }] as unknown as T[]) : [] };
          }
          if (s.startsWith("SELECT activity_type, COUNT(*)")) {
            return { results: [] as T[] };
          }
          if (s.startsWith("SELECT * FROM activitypub_activities_v1 WHERE post_slug = ?")) {
            return { results: [] as T[] };
          }
          if (s.startsWith("SELECT * FROM blog_images_v1 WHERE filename = ?")) {
            return { results: images.filter((i) => i.filename === bound[0]) as unknown as T[] };
          }
          if (s.startsWith("SELECT * FROM blog_images_v1 ORDER BY")) {
            return { results: images as unknown as T[] };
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
          } else if (s.startsWith("UPDATE blog_posts_v1 SET")) {
            const slug = bound[bound.length - 1];
            const post = posts.find((p) => p.slug === slug);
            if (post) {
              post.title = bound[0];
              post.content = bound[1];
            }
          } else if (s.startsWith("DELETE FROM blog_posts_v1 WHERE slug = ?")) {
            const idx = posts.findIndex((p) => p.slug === bound[0]);
            if (idx !== -1) {
              posts.splice(idx, 1);
              return { meta: { changes: 1 } };
            }
            return { meta: { changes: 0 } };
          } else if (s.startsWith("INSERT INTO draft_posts_v1")) {
            drafts.push({
              id: drafts.length + 1,
              title: bound[0],
              slug: bound[1],
              content: bound[2],
              content_type: bound[3],
              author_email: bound[4],
              author_name: bound[5],
              verification_token: bound[6],
              expires_at: bound[7],
              created_at: new Date().toISOString(),
            });
          } else if (s.startsWith("INSERT INTO email_verifications_v1")) {
            verifications.push({
              id: verifications.length + 1,
              email: bound[0],
              token: bound[1],
              draft_post_id: bound[2],
              expires_at: bound[3],
            });
          } else if (s.startsWith("INSERT INTO blog_images_v1")) {
            images.push({
              id: images.length + 1,
              filename: bound[0],
              original_filename: bound[1],
              mime_type: bound[2],
              file_size: bound[3],
              width: null,
              height: null,
              alt_text: bound[6],
              post_slug: bound[7],
              uploaded_by_email: bound[8],
              blob_key: bound[9],
              created_at: new Date().toISOString(),
            });
          } else if (s.startsWith("INSERT OR REPLACE INTO activitypub_activities_v1")) {
            activities.push({ activity_id: bound[0], activity_type: bound[1], actor_id: bound[2], post_slug: bound[5] });
          } else if (s.startsWith("INSERT INTO syndication_logs_v1")) {
            syndicationLogs.push({ post_slug: bound[0], service: bound[1], status: bound[3] });
          }
          return { meta: { changes: 1 } };
        },
      };
      return stmt;
    },
  } as unknown as D1Database;

  const bucket = {
    async get(key: string) {
      const obj = r2Map.get(key);
      if (!obj) return null;
      return {
        body: obj.bytes,
        size: obj.bytes.byteLength,
        httpEtag: `"etag-${key}"`,
        httpMetadata: { contentType: obj.contentType },
      };
    },
    async put(key: string, bytes: Uint8Array, opts?: any) {
      r2Map.set(key, {
        bytes,
        contentType: opts?.httpMetadata?.contentType || "application/octet-stream",
      });
    },
    async delete(key: string) {
      r2Map.delete(key);
    },
  } as unknown as R2Bucket;

  const env: WorkerEnv = {
    DB: db,
    IMAGES_BUCKET: bucket,
    ADMIN_PASSWORD: "admin-test-password",
    BASE_URL: "posthero.us",
    ACTIVITYPUB_DOMAIN: "posthero.us",
    ALLOWED_EMAIL_ADDRESSES: "paul@example.com",
  };

  return { env, drafts, verifications, r2Map };
}

describe("HTTP routes & email handler", () => {
  let env: WorkerEnv;
  let drafts: Array<Record<string, any>>;

  beforeEach(() => {
    const mock = createMockEnv();
    env = mock.env;
    drafts = mock.drafts;
  });

  it("serves blog home HTML and ActivityPub actor via content negotiation", async () => {
    const htmlRes = await app.fetch(new Request("https://posthero.us/"), env);
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain("Hello Cloudflare");
    expect(html).toContain('<meta name="color-scheme" content="light dark">');

    const apRes = await app.fetch(
      new Request("https://posthero.us/", { headers: { Accept: "application/activity+json" } }),
      env,
    );
    expect(apRes.status).toBe(200);
    const actor = (await apRes.json()) as { type: string; preferredUsername: string };
    expect(actor.type).toBe("Person");
    expect(actor.preferredUsername).toBe("blog");
  });

  it("serves post page, RSS, Atom, JSON Feed, WebFinger, and R2 images", async () => {
    const postRes = await app.fetch(new Request("https://posthero.us/post/hello-cloudflare"), env);
    expect(postRes.status).toBe(200);
    expect(await postRes.text()).toContain('src="/images/logo.png"');

    const rssRes = await app.fetch(new Request("https://posthero.us/rss"), env);
    expect(rssRes.status).toBe(200);
    expect(rssRes.headers.get("content-type")).toContain("application/rss+xml");
    expect(await rssRes.text()).toContain("https://posthero.us/post/hello-cloudflare");

    const atomRes = await app.fetch(new Request("https://posthero.us/feed.xml"), env);
    expect(atomRes.status).toBe(200);
    expect(atomRes.headers.get("content-type")).toContain("application/atom+xml");

    const jsonRes = await app.fetch(new Request("https://posthero.us/feed.json"), env);
    expect(jsonRes.status).toBe(200);
    const jsonFeed = (await jsonRes.json()) as { items: unknown[] };
    expect(jsonFeed.items).toHaveLength(1);

    const wfRes = await app.fetch(
      new Request("https://posthero.us/.well-known/webfinger?resource=acct:blog@posthero.us"),
      env,
    );
    expect(wfRes.status).toBe(200);
    const wf = (await wfRes.json()) as { subject: string };
    expect(wf.subject).toBe("acct:blog@posthero.us");

    const imgRes = await app.fetch(new Request("https://posthero.us/images/logo.png"), env);
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await imgRes.arrayBuffer())).toEqual(new Uint8Array([137, 80, 78, 71]));
  });

  it("supports search and archive routes", async () => {
    const searchRes = await app.fetch(new Request("https://posthero.us/search?q=Cloudflare"), env);
    expect(searchRes.status).toBe(200);
    expect(await searchRes.text()).toContain("Hello Cloudflare");

    const apiSearchRes = await app.fetch(new Request("https://posthero.us/api/search?q=Cloudflare"), env);
    expect(apiSearchRes.status).toBe(200);
    const data = (await apiSearchRes.json()) as { posts: Array<{ slug: string }> };
    expect(data.posts[0].slug).toBe("hello-cloudflare");

    const archRes = await app.fetch(new Request("https://posthero.us/archive/2025/07"), env);
    expect(archRes.status).toBe(200);
    expect(await archRes.text()).toContain("Hello Cloudflare");
  });

  it("rejects unauthenticated /admin and ?password= query auth, and allows cookie session", async () => {
    const unauth = await app.fetch(
      new Request("https://posthero.us/admin?password=admin-test-password"),
      env,
    );
    expect(unauth.status).toBe(401);

    const apiUnauth = await app.fetch(
      new Request("https://posthero.us/api/posts/hello-cloudflare?password=admin-test-password", {
        method: "DELETE",
      }),
      env,
    );
    expect(apiUnauth.status).toBe(401);

    const token = await createSessionToken({ sub: "admin", role: "admin" }, env);
    const authed = await app.fetch(
      new Request("https://posthero.us/admin", {
        headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}` },
      }),
      env,
    );
    expect(authed.status).toBe(200);
    expect(await authed.text()).toContain("Postherous Studio");
  });

  it("validates email allowlist, SPF/DKIM headers, and processes inbound email into draft", async () => {
    expect(isEmailAllowed("Paul <paul@example.com>", env)).toBe(true);
    expect(isEmailAllowed("evil@attacker.test", env)).toBe(false);

    expect(
      hasAcceptableEmailAuth(new Headers({ "authentication-results": "mx.cloudflare.net; dkim=pass; spf=pass" })).ok,
    ).toBe(true);
    expect(
      hasAcceptableEmailAuth(new Headers({ "authentication-results": "mx.cloudflare.net; dmarc=fail; spf=fail" })).ok,
    ).toBe(false);

    const rawMime = [
      "From: Paul Kinlan <paul@example.com>",
      "To: post@posthero.us",
      "Subject: Email Draft Test",
      "Content-Type: text/html; charset=utf-8",
      "",
      "<p>Sent via email!</p><script>alert(1)</script>",
    ].join("\r\n");

    let rejectedReason = "";
    const fakeMessage = {
      from: "paul@example.com",
      to: "post@posthero.us",
      headers: new Headers({
        subject: "Email Draft Test",
        "authentication-results": "mx.cloudflare.net; spf=pass; dkim=pass",
      }),
      raw: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(rawMime));
          controller.close();
        },
      }),
      rawSize: rawMime.length,
      setReject(reason: string) {
        rejectedReason = reason;
      },
      async forward() {},
      async reply() {},
    } as unknown as ForwardableEmailMessage;

    const fakeCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    await worker.email(fakeMessage, env, fakeCtx);

    expect(rejectedReason).toBe("");
    expect(drafts).toHaveLength(1);
    expect(drafts[0].title).toBe("Email Draft Test");
    expect(drafts[0].content).toBe("<p>Sent via email!</p>");
  });
});
