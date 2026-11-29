import { Hono } from "hono";
import type { WorkerEnv } from "./types.ts";
import {
  authenticatePassword,
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  createCsrfToken,
  createSessionToken,
  getAuthenticatedSession,
  isAdminConfigured,
  verifyCsrfToken,
  type AdminSession,
} from "./lib/auth.ts";
import { sanitizeHtml } from "./lib/html-sanitizer.ts";
import { prefersMarkdown, renderLlmsTxt, renderPostMarkdown } from "./lib/markdown.ts";
import {
  formatDisplayDate,
  isHTML,
  logError,
  logInfo,
  resolveActivityPubDomain,
  resolveCanonicalBaseUrl,
  resolveRequestOrigin,
  slugify,
  textToHTML,
  truncateHTML,
} from "./lib/utils.ts";
import {
  createPost,
  deleteDraftById,
  deletePost,
  deletePostsByAuthorEmail,
  deleteWebmentionById,
  generateUniqueSlug,
  getAdjacentPosts,
  getAllFollowers,
  getAllImages,
  getAllPosts,
  getAllWebmentions,
  getApprovedWebmentionsByPostSlug,
  getArchiveBuckets,
  getBlogConfig,
  getDraftPostById,
  getEmailVerificationByToken,
  getFollowerCount,
  getImagesByPostSlug,
  getImagesByUser,
  getPendingDrafts,
  getPostActivityCounts,
  getPostBySlug,
  getPostCount,
  getPostReplies,
  getPostsByArchive,
  getRecentPosts,
  getRecentSyndicationLogs,
  markEmailVerified,
  publishDraftPost,
  searchPosts,
  updateConfigValue,
  updatePost,
  updateWebmentionStatus,
  getActiveFollowers,
} from "./db/queries.ts";
import {
  buildFollowersResponse,
  buildNoteObject,
  buildOutboxResponse,
  generateActorDocument,
  processInboxActivity,
  publishToActivityPub,
  type ActivityPubActivity,
} from "./services/activitypub.ts";
import { notifyAudioFeedWebhook } from "./services/audio-webhook.ts";
import { publishToATProtocol } from "./services/bluesky.ts";
import { handleInboundEmail } from "./services/email.ts";
import { generateAtomFeed, generateJSONFeed, generateRSSFeed } from "./services/feeds.ts";
import {
  deleteImageCompletely,
  getImageUrl,
  serveImageFromR2,
  storeImageFromFile,
} from "./services/images.ts";
import { generateWebFingerResponse, isValidWebFingerResource } from "./services/webfinger.ts";
import { processWebmention } from "./services/webmention.ts";
import { handleWebSubSubscription, notifyWebSubSubscribers } from "./services/websub.ts";
import {
  renderActorPage,
  renderArchivePage,
  renderBlogHomePage,
  renderFollowersPage,
  renderNotFoundPage,
  renderPostPage,
  renderSearchPage,
  renderVerificationResultPage,
} from "./views/blog.ts";
import {
  renderAdminLoginPage,
  renderAdminStudioPage,
  type AdminTab,
} from "./views/admin.ts";

export const app = new Hono<{ Bindings: WorkerEnv }>();

// Baseline security headers
app.use("*", async (c, next) => {
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");
  c.header("X-Frame-Options", "SAMEORIGIN");
});

app.onError((err, c) => {
  logError("unhandled_worker_error", err, { path: c.req.path, method: c.req.method });
  if (c.req.path.startsWith("/api/")) {
    return c.json({ error: "Internal server error" }, 500);
  }
  return c.text("Internal server error", 500);
});

function prefersActivityPub(acceptHeader: string): boolean {
  if (!acceptHeader) return false;
  const lower = acceptHeader.toLowerCase();
  const apIdx = lower.indexOf("application/activity+json");
  const ldIdx = lower.indexOf("application/ld+json");
  const htmlIdx = lower.indexOf("text/html");

  const firstJsonIdx =
    apIdx !== -1 && ldIdx !== -1
      ? Math.min(apIdx, ldIdx)
      : apIdx !== -1
        ? apIdx
        : ldIdx;

  if (firstJsonIdx === -1) return false;
  if (htmlIdx === -1) return true;
  return firstJsonIdx < htmlIdx;
}

function sanitizeRedirectNext(raw: string | undefined): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//")) return "/admin";
  return raw;
}

type BackgroundContext = {
  executionCtx?: { waitUntil: (promise: Promise<unknown>) => void };
};

function runInBackground(c: BackgroundContext, promise: Promise<unknown>): void {
  try {
    if (c.executionCtx && typeof c.executionCtx.waitUntil === "function") {
      c.executionCtx.waitUntil(promise);
      return;
    }
  } catch {
    // In unit tests without ExecutionContext, fall through cleanly
  }
  void promise;
}

function syndicatePostInBackground(
  c: BackgroundContext,
  env: WorkerEnv,
  post: Awaited<ReturnType<typeof createPost>>,
  baseUrl: string,
): void {
  const work = Promise.allSettled([
    notifyWebSubSubscribers(env, post.slug, baseUrl),
    publishToActivityPub(env, post, baseUrl),
    publishToATProtocol(env, post, baseUrl),
    notifyAudioFeedWebhook(env, post, baseUrl),
  ]);
  runInBackground(c, work);
}

// ===== PUBLIC BLOG & DISCOVERY ROUTES =====

app.get("/", async (c) => {
  const canonicalBase = resolveCanonicalBaseUrl(c.env, c.req.raw);
  const config = await getBlogConfig(c.env.DB);

  if (prefersActivityPub(c.req.header("accept") || "")) {
    const actor = await generateActorDocument(c.env, config, canonicalBase);
    return c.json(actor, 200, { "Content-Type": "application/activity+json; charset=utf-8" });
  }

  const page = Math.max(1, Number.parseInt(c.req.query("page") || "1", 10) || 1);
  const offset = (page - 1) * config.posts_per_page;
  const [posts, totalPosts, archiveBuckets] = await Promise.all([
    getAllPosts(c.env.DB, config.posts_per_page, offset),
    getPostCount(c.env.DB),
    getArchiveBuckets(c.env.DB),
  ]);

  const html = renderBlogHomePage({
    posts,
    totalPosts,
    page,
    perPage: config.posts_per_page,
    archiveBuckets,
    baseUrl: canonicalBase,
    config,
  });

  return c.html(html, 200, {
    Link: `<${canonicalBase}/actor>; rel="alternate"; type="application/activity+json"`,
  });
});

app.get("/post/:slug", async (c) => {
  const rawSlug = c.req.param("slug");
  const isMarkdownExt = rawSlug.endsWith(".md") && rawSlug.length > 3;
  const slug = isMarkdownExt ? rawSlug.slice(0, -3) : rawSlug;
  const accept = c.req.header("accept") || "";
  const canonicalBase = resolveCanonicalBaseUrl(c.env, c.req.raw);
  const [post, config] = await Promise.all([
    getPostBySlug(c.env.DB, slug),
    getBlogConfig(c.env.DB),
  ]);

  if (!post) {
    if (isMarkdownExt || prefersMarkdown(accept)) {
      return c.text("# Post Not Found\n", 404, {
        "Content-Type": "text/markdown; charset=utf-8",
        Vary: "Accept",
      });
    }
    return c.html(renderNotFoundPage(canonicalBase, config), 404);
  }

  if (isMarkdownExt || (!prefersActivityPub(accept) && prefersMarkdown(accept))) {
    const markdown = renderPostMarkdown(post, canonicalBase, config);
    return c.text(markdown, 200, {
      "Content-Type": "text/markdown; charset=utf-8",
      Vary: "Accept",
    });
  }

  const [activityCounts, replies, webmentions] = await Promise.all([
    getPostActivityCounts(c.env.DB, slug),
    getPostReplies(c.env.DB, slug),
    getApprovedWebmentionsByPostSlug(c.env.DB, slug),
  ]);

  if (prefersActivityPub(accept)) {
    const note = buildNoteObject(post, canonicalBase, activityCounts.replies);
    return c.json(note, 200, {
      "Content-Type": "application/activity+json; charset=utf-8",
      Vary: "Accept",
    });
  }

  const adjacent = await getAdjacentPosts(c.env.DB, post.published_at, post.id);
  const html = renderPostPage({
    post,
    baseUrl: canonicalBase,
    config,
    activityCounts,
    replies,
    webmentions,
    adjacent,
  });

  return c.html(html, 200, {
    Vary: "Accept",
    Link: [
      `<${canonicalBase}/post/${encodeURIComponent(slug)}>; rel="alternate"; type="application/activity+json"`,
      `<${canonicalBase}/post/${encodeURIComponent(slug)}.md>; rel="alternate"; type="text/markdown"`,
      `<${canonicalBase}/webmention>; rel="webmention"`,
    ].join(", "),
  });
});

app.get("/post/:slug/replies", async (c) => {
  const slug = c.req.param("slug");
  const canonicalBase = resolveCanonicalBaseUrl(c.env, c.req.raw);
  const post = await getPostBySlug(c.env.DB, slug);
  if (!post) {
    return c.json({ error: "Post not found" }, 404);
  }
  const replies = await getPostReplies(c.env.DB, slug);
  return c.json(
    {
      "@context": "https://www.w3.org/ns/activitystreams",
      type: "OrderedCollection",
      id: `${canonicalBase}/post/${encodeURIComponent(slug)}/replies`,
      totalItems: replies.length,
      orderedItems: replies.map((r) => {
        try {
          return r.activity_data ? JSON.parse(r.activity_data) : { id: r.object_id, actor: r.actor_id };
        } catch {
          return { id: r.object_id, actor: r.actor_id };
        }
      }),
    },
    200,
    { "Content-Type": "application/activity+json; charset=utf-8" },
  );
});

app.get("/search", async (c) => {
  const q = (c.req.query("q") || "").trim();
  const canonicalBase = resolveCanonicalBaseUrl(c.env, c.req.raw);
  const [config, posts] = await Promise.all([
    getBlogConfig(c.env.DB),
    q ? searchPosts(c.env.DB, q) : Promise.resolve([]),
  ]);
  return c.html(renderSearchPage({ query: q, posts, baseUrl: canonicalBase, config }));
});

app.get("/archive", async (c) => {
  const canonicalBase = resolveCanonicalBaseUrl(c.env, c.req.raw);
  const [config, buckets, posts] = await Promise.all([
    getBlogConfig(c.env.DB),
    getArchiveBuckets(c.env.DB),
    getAllPosts(c.env.DB, 100, 0),
  ]);
  return c.html(renderArchivePage({ buckets, posts, baseUrl: canonicalBase, config }));
});

app.get("/archive/:year", async (c) => {
  const year = c.req.param("year");
  const canonicalBase = resolveCanonicalBaseUrl(c.env, c.req.raw);
  const [config, buckets, posts] = await Promise.all([
    getBlogConfig(c.env.DB),
    getArchiveBuckets(c.env.DB),
    getPostsByArchive(c.env.DB, year),
  ]);
  return c.html(renderArchivePage({ buckets, posts, selectedYear: year, baseUrl: canonicalBase, config }));
});

app.get("/archive/:year/:month", async (c) => {
  const year = c.req.param("year");
  const month = c.req.param("month");
  const canonicalBase = resolveCanonicalBaseUrl(c.env, c.req.raw);
  const [config, buckets, posts] = await Promise.all([
    getBlogConfig(c.env.DB),
    getArchiveBuckets(c.env.DB),
    getPostsByArchive(c.env.DB, year, month),
  ]);
  return c.html(
    renderArchivePage({
      buckets,
      posts,
      selectedYear: year,
      selectedMonth: month.padStart(2, "0"),
      baseUrl: canonicalBase,
      config,
    }),
  );
});

// ===== FEEDS (RSS 2.0, ATOM 1.0, JSON FEED 1.1) =====

app.get("/rss", async (c) => {
  const canonicalBase = resolveCanonicalBaseUrl(c.env, c.req.raw);
  const [posts, config] = await Promise.all([
    getRecentPosts(c.env.DB, 50),
    getBlogConfig(c.env.DB),
  ]);
  const xml = generateRSSFeed(posts, canonicalBase, config, c.env.WEBSUB_HUB_URL);
  return c.text(xml, 200, {
    "Content-Type": "application/rss+xml; charset=utf-8",
    "Cache-Control": "public, max-age=600",
  });
});

app.get("/feed.xml", async (c) => {
  const canonicalBase = resolveCanonicalBaseUrl(c.env, c.req.raw);
  const [posts, config] = await Promise.all([
    getRecentPosts(c.env.DB, 50),
    getBlogConfig(c.env.DB),
  ]);
  const xml = generateAtomFeed(posts, canonicalBase, config, c.env.WEBSUB_HUB_URL);
  return c.text(xml, 200, {
    "Content-Type": "application/atom+xml; charset=utf-8",
    "Cache-Control": "public, max-age=600",
  });
});

app.get("/feed.json", async (c) => {
  const canonicalBase = resolveCanonicalBaseUrl(c.env, c.req.raw);
  const [posts, config] = await Promise.all([
    getRecentPosts(c.env.DB, 50),
    getBlogConfig(c.env.DB),
  ]);
  const feed = generateJSONFeed(posts, canonicalBase, config);
  return c.json(feed, 200, {
    "Content-Type": "application/feed+json; charset=utf-8",
    "Cache-Control": "public, max-age=600",
  });
});

// ===== AGENT-READABLE DIRECTORY, ATPROTO DID & WEBMENTIONS =====

app.get("/llms.txt", async (c) => {
  const canonicalBase = resolveCanonicalBaseUrl(c.env, c.req.raw);
  const [posts, config] = await Promise.all([
    getRecentPosts(c.env.DB, 50),
    getBlogConfig(c.env.DB),
  ]);
  return c.text(renderLlmsTxt(posts, canonicalBase, config), 200, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "public, max-age=600",
  });
});

const VALID_ATPROTO_DID_REGEX = /^did:[a-z0-9]+:[A-Za-z0-9._:%-]+$/;

app.get("/.well-known/atproto-did", (c) => {
  const did = (c.env.ATPROTO_DID || "").trim();
  if (!did || did.length > 256 || !VALID_ATPROTO_DID_REGEX.test(did)) {
    return c.text("Not found", 404);
  }
  return c.text(did, 200, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "public, max-age=3600",
  });
});

app.post("/webmention", async (c) => {
  const contentType = (c.req.header("content-type") || "").toLowerCase();
  if (contentType && !contentType.includes("application/x-www-form-urlencoded")) {
    return c.json(
      { error: "Unsupported Content-Type: expected application/x-www-form-urlencoded" },
      415,
    );
  }

  const rawBody = await c.req.text();
  if (rawBody.length > 16_384) {
    return c.json({ error: "Request body too large" }, 400);
  }

  const params = new URLSearchParams(rawBody);
  const source = params.get("source") || "";
  const target = params.get("target") || "";

  const result = await processWebmention(c.env, c.req.raw, source, target);
  if (result.ok) {
    return c.json({ status: "accepted", message: result.message }, 202);
  }
  return c.json({ error: result.message }, 400);
});

// ===== R2 IMAGES =====

app.get("/images/:filename", async (c) => {
  const filename = c.req.param("filename");
  return serveImageFromR2(c.env, filename, c.req.raw);
});

// ===== ACTIVITYPUB & WEBFINGER =====

app.get("/.well-known/webfinger", async (c) => {
  const resource = c.req.query("resource") || "";
  if (!resource) {
    return c.json({ error: "Missing resource parameter" }, 400);
  }
  if (!isValidWebFingerResource(resource)) {
    return c.json({ error: "Invalid resource format" }, 400);
  }

  const canonicalBase = resolveCanonicalBaseUrl(c.env, c.req.raw);
  const requestOrigin = resolveRequestOrigin(c.req.raw, c.env);
  const allowedDomains = Array.from(
    new Set([
      resolveActivityPubDomain(c.env, c.req.raw),
      new URL(canonicalBase).hostname,
      new URL(requestOrigin).hostname,
    ]),
  );

  const config = await getBlogConfig(c.env.DB);
  const jrd = generateWebFingerResponse(resource, allowedDomains, canonicalBase, config.blog_title);
  if (!jrd) {
    return c.json({ error: "Resource not found" }, 404);
  }

  return c.json(jrd, 200, {
    "Content-Type": "application/jrd+json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET",
  });
});

app.get("/actor", async (c) => {
  const canonicalBase = resolveCanonicalBaseUrl(c.env, c.req.raw);
  const domain = resolveActivityPubDomain(c.env, c.req.raw);
  const config = await getBlogConfig(c.env.DB);

  if (prefersActivityPub(c.req.header("accept") || "")) {
    const actor = await generateActorDocument(c.env, config, canonicalBase);
    return c.json(actor, 200, { "Content-Type": "application/activity+json; charset=utf-8" });
  }

  const html = renderActorPage({ baseUrl: canonicalBase, domain, config });
  return c.html(html, 200, {
    Link: `<${canonicalBase}/actor>; rel="alternate"; type="application/activity+json"`,
  });
});

app.post("/inbox", async (c) => {
  const rawBody = await c.req.text();
  let activity: ActivityPubActivity;
  try {
    activity = JSON.parse(rawBody) as ActivityPubActivity;
  } catch {
    return c.json({ error: "Invalid JSON payload" }, 400);
  }

  const canonicalBase = resolveCanonicalBaseUrl(c.env, c.req.raw);
  const result = await processInboxActivity(c.env, activity, canonicalBase, {
    request: c.req.raw,
    rawBody,
  });

  if (result.success) {
    return c.text("", result.status as 202);
  }
  return c.json({ error: result.message }, result.status as 400 | 401);
});

app.get("/outbox", async (c) => {
  const canonicalBase = resolveCanonicalBaseUrl(c.env, c.req.raw);
  const posts = await getRecentPosts(c.env.DB, 100);
  const outbox = buildOutboxResponse(posts, canonicalBase, c.req.query("page"));
  return c.json(outbox, 200, { "Content-Type": "application/activity+json; charset=utf-8" });
});

app.get("/followers", async (c) => {
  const canonicalBase = resolveCanonicalBaseUrl(c.env, c.req.raw);
  const [followers, followerCount] = await Promise.all([
    getActiveFollowers(c.env.DB),
    getFollowerCount(c.env.DB),
  ]);
  const doc = buildFollowersResponse(followers, followerCount, canonicalBase, c.req.query("page"));
  return c.json(doc, 200, { "Content-Type": "application/activity+json; charset=utf-8" });
});

app.get("/following", (c) => {
  const canonicalBase = resolveCanonicalBaseUrl(c.env, c.req.raw);
  return c.json(
    {
      "@context": "https://www.w3.org/ns/activitystreams",
      type: "OrderedCollection",
      id: `${canonicalBase}/following`,
      totalItems: 0,
      orderedItems: [],
    },
    200,
    { "Content-Type": "application/activity+json; charset=utf-8" },
  );
});

app.get("/followers-list", async (c) => {
  const canonicalBase = resolveCanonicalBaseUrl(c.env, c.req.raw);
  const domain = resolveActivityPubDomain(c.env, c.req.raw);
  const [followers, followerCount, config] = await Promise.all([
    getActiveFollowers(c.env.DB),
    getFollowerCount(c.env.DB),
    getBlogConfig(c.env.DB),
  ]);
  return c.html(renderFollowersPage({ followers, followerCount, baseUrl: canonicalBase, domain, config }));
});

// ===== WEBSUB & EMAIL VERIFICATION =====

app.get("/websub", async (c) => {
  const mode = c.req.query("hub.mode") || "";
  const callback = c.req.query("hub.callback") || "";
  const topic = c.req.query("hub.topic") || "";
  if (!mode || !callback || !topic) {
    return c.text("Missing required WebSub parameters", 400);
  }
  const canonicalBase = resolveCanonicalBaseUrl(c.env, c.req.raw);
  const leaseRaw = c.req.query("hub.lease_seconds");
  const result = await handleWebSubSubscription(
    c.env,
    {
      mode,
      callback,
      topic,
      challenge: c.req.query("hub.challenge"),
      leaseSeconds: leaseRaw ? Number.parseInt(leaseRaw, 10) : undefined,
      secret: c.req.query("hub.secret"),
    },
    canonicalBase,
  );
  return c.text(result.body, result.status as 200 | 400);
});

app.get("/verify-email", async (c) => {
  const canonicalBase = resolveCanonicalBaseUrl(c.env, c.req.raw);
  const config = await getBlogConfig(c.env.DB);
  const token = (c.req.query("token") || "").trim();

  if (!token) {
    return c.html(
      renderVerificationResultPage({
        success: false,
        title: "Missing Verification Token",
        message: "No verification token was provided.",
        baseUrl: canonicalBase,
        config,
      }),
      400,
    );
  }

  const verification = await getEmailVerificationByToken(c.env.DB, token);
  if (!verification) {
    return c.html(
      renderVerificationResultPage({
        success: false,
        title: "Invalid Verification Link",
        message: "This verification token is invalid or has already been consumed.",
        baseUrl: canonicalBase,
        config,
      }),
      404,
    );
  }

  if (verification.verified_at) {
    return c.html(
      renderVerificationResultPage({
        success: true,
        title: "Already Published",
        message: "This email post has already been verified and published.",
        baseUrl: canonicalBase,
        config,
      }),
    );
  }

  if (new Date(verification.expires_at) < new Date()) {
    return c.html(
      renderVerificationResultPage({
        success: false,
        title: "Verification Link Expired",
        message: "This verification link expired after 24 hours. Please resend your email.",
        baseUrl: canonicalBase,
        config,
      }),
      410,
    );
  }

  await markEmailVerified(c.env.DB, token);
  const post = await publishDraftPost(c.env.DB, token);
  const postUrl = `/post/${encodeURIComponent(post.slug)}`;

  syndicatePostInBackground(c, c.env, post, canonicalBase);

  return c.html(
    renderVerificationResultPage({
      success: true,
      title: "Post Verified & Published!",
      message: `Your post "${post.title}" is now live.`,
      postUrl,
      baseUrl: canonicalBase,
      config,
    }),
  );
});

// ===== PUBLIC READ APIS =====

app.get("/api/posts", async (c) => {
  const limit = Math.min(100, Math.max(1, Number.parseInt(c.req.query("limit") || "20", 10) || 20));
  const offset = Math.max(0, Number.parseInt(c.req.query("offset") || "0", 10) || 0);
  const [posts, total] = await Promise.all([
    getAllPosts(c.env.DB, limit, offset),
    getPostCount(c.env.DB),
  ]);
  return c.json({ posts, total, limit, offset });
});

app.get("/api/posts/:slug", async (c) => {
  const slug = c.req.param("slug");
  const post = await getPostBySlug(c.env.DB, slug);
  if (!post) {
    return c.json({ error: "Post not found" }, 404);
  }
  const activityCounts = await getPostActivityCounts(c.env.DB, slug);
  return c.json({ post, activityCounts });
});

app.get("/api/posts/:slug/activities", async (c) => {
  const slug = c.req.param("slug");
  const post = await getPostBySlug(c.env.DB, slug);
  if (!post) {
    return c.json({ error: "Post not found" }, 404);
  }
  const [activityCounts, replies] = await Promise.all([
    getPostActivityCounts(c.env.DB, slug),
    getPostReplies(c.env.DB, slug),
  ]);
  return c.json({ activityCounts, replies });
});

app.get("/api/posts/:slug/images", async (c) => {
  const slug = c.req.param("slug");
  const canonicalBase = resolveCanonicalBaseUrl(c.env, c.req.raw);
  const images = await getImagesByPostSlug(c.env.DB, slug);
  return c.json({
    images: images.map((img) => ({
      id: img.id,
      filename: img.filename,
      originalFilename: img.original_filename,
      url: getImageUrl(img.filename, canonicalBase),
      mimeType: img.mime_type,
      fileSize: img.file_size,
      altText: img.alt_text,
      createdAt: img.created_at,
    })),
  });
});

app.get("/api/followers", async (c) => {
  const [followers, totalFollowers] = await Promise.all([
    getActiveFollowers(c.env.DB),
    getFollowerCount(c.env.DB),
  ]);
  return c.json({
    totalFollowers,
    followers: followers.map((f) => ({
      actorId: f.actor_id,
      username: f.actor_username,
      displayName: f.actor_display_name,
      domain: f.actor_domain,
      iconUrl: f.actor_icon_url,
      followedAt: f.followed_at,
      lastActivityAt: f.last_activity_at,
      isActive: f.is_active === 1,
    })),
  });
});

app.get("/api/search", async (c) => {
  const q = (c.req.query("q") || "").trim();
  if (!q) return c.json({ query: "", posts: [] });
  const posts = await searchPosts(c.env.DB, q, 30);
  return c.json({
    query: q,
    posts: posts.map((p) => ({
      slug: p.slug,
      title: p.title,
      author_name: p.author_name,
      author_email: p.author_email,
      published_at: p.published_at,
      display_date: formatDisplayDate(p.published_at),
      excerpt: truncateHTML(p.content, 200),
    })),
  });
});

// ===== ADMIN STUDIO AUTHENTICATION & PAGES =====

app.get("/admin/login", async (c) => {
  const session = await getAuthenticatedSession(c.req.raw, c.env);
  const nextUrl = sanitizeRedirectNext(c.req.query("next"));
  if (session) {
    return c.redirect(nextUrl, 302);
  }
  const canonicalBase = resolveCanonicalBaseUrl(c.env, c.req.raw);
  const config = await getBlogConfig(c.env.DB);
  return c.html(
    renderAdminLoginPage({
      nextUrl,
      isConfigured: isAdminConfigured(c.env),
      baseUrl: canonicalBase,
      config,
    }),
  );
});

app.post("/admin/login", async (c) => {
  const form = await c.req.formData();
  const password = String(form.get("password") || "");
  const nextUrl = sanitizeRedirectNext(String(form.get("next") || "/admin"));
  const canonicalBase = resolveCanonicalBaseUrl(c.env, c.req.raw);
  const config = await getBlogConfig(c.env.DB);

  const auth = await authenticatePassword(password, c.env);
  if (!auth.valid || !auth.role) {
    return c.html(
      renderAdminLoginPage({
        nextUrl,
        errorMessage: "Invalid password.",
        isConfigured: isAdminConfigured(c.env),
        baseUrl: canonicalBase,
        config,
      }),
      401,
    );
  }

  const token = await createSessionToken({ sub: auth.role, role: auth.role }, c.env);
  const isHttps = new URL(c.req.url).protocol === "https:";
  return new Response(null, {
    status: 302,
    headers: {
      Location: nextUrl,
      "Set-Cookie": buildSessionCookieHeader(token, isHttps),
    },
  });
});

app.post("/admin/logout", (c) => {
  const isHttps = new URL(c.req.url).protocol === "https:";
  return new Response(null, {
    status: 302,
    headers: {
      Location: "/admin/login",
      "Set-Cookie": buildClearSessionCookieHeader(isHttps),
    },
  });
});

app.post("/api/auth/login", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { password?: string };
  const auth = await authenticatePassword(body.password || "", c.env);
  if (!auth.valid || !auth.role) {
    return c.json({ error: "Invalid credentials" }, 401);
  }
  const token = await createSessionToken({ sub: auth.role, role: auth.role }, c.env);
  const isHttps = new URL(c.req.url).protocol === "https:";
  return c.json(
    { ok: true, role: auth.role },
    200,
    { "Set-Cookie": buildSessionCookieHeader(token, isHttps) },
  );
});

app.post("/api/auth/logout", (c) => {
  const isHttps = new URL(c.req.url).protocol === "https:";
  return c.json(
    { ok: true },
    200,
    { "Set-Cookie": buildClearSessionCookieHeader(isHttps) },
  );
});

async function renderStudioResponse(c: any, defaultTab: AdminTab) {
  const session = await getAuthenticatedSession(c.req.raw, c.env);
  const canonicalBase = resolveCanonicalBaseUrl(c.env, c.req.raw);
  const config = await getBlogConfig(c.env.DB);

  if (!session) {
    const accept = c.req.header("accept") || "";
    if (accept.includes("application/json") && !accept.includes("text/html")) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    return c.html(
      renderAdminLoginPage({
        nextUrl: new URL(c.req.url).pathname + new URL(c.req.url).search,
        isConfigured: isAdminConfigured(c.env),
        baseUrl: canonicalBase,
        config,
      }),
      401,
    );
  }

  const tabParam = (c.req.query("tab") || defaultTab) as AdminTab;
  const validTabs: AdminTab[] = [
    "posts",
    "editor",
    "drafts",
    "webmentions",
    "images",
    "config",
    "federation",
  ];
  const activeTab: AdminTab = validTabs.includes(tabParam) ? tabParam : defaultTab;
  const editSlug = c.req.query("slug");

  const [posts, drafts, webmentions, images, followers, syndicationLogs, initialEditPost, csrfToken] =
    await Promise.all([
      getAllPosts(c.env.DB, 100, 0),
      getPendingDrafts(c.env.DB),
      getAllWebmentions(c.env.DB, 100),
      getAllImages(c.env.DB, 100, 0),
      getAllFollowers(c.env.DB),
      getRecentSyndicationLogs(c.env.DB, 50),
      editSlug ? getPostBySlug(c.env.DB, editSlug) : Promise.resolve(null),
      createCsrfToken(session, c.env),
    ]);

  return c.html(
    renderAdminStudioPage({
      session,
      activeTab: initialEditPost ? "editor" : activeTab,
      posts,
      drafts,
      webmentions,
      images,
      followers,
      syndicationLogs,
      config,
      baseUrl: canonicalBase,
      csrfToken,
      initialEditPost,
    }),
  );
}

app.get("/admin", (c) => renderStudioResponse(c, "posts"));

app.get("/edit", async (c) => {
  const session = await getAuthenticatedSession(c.req.raw, c.env);
  if (!session) {
    const slug = c.req.query("slug");
    const next = slug ? `/edit?slug=${encodeURIComponent(slug)}` : "/edit";
    return c.redirect(`/admin/login?next=${encodeURIComponent(next)}`, 302);
  }
  return renderStudioResponse(c, "editor");
});

app.get("/upload", async (c) => {
  const session = await getAuthenticatedSession(c.req.raw, c.env);
  if (!session) {
    return c.redirect(`/admin/login?next=${encodeURIComponent("/upload")}`, 302);
  }
  return renderStudioResponse(c, "images");
});

app.get("/config", async (c) => {
  const session = await getAuthenticatedSession(c.req.raw, c.env);
  if (!session) {
    return c.redirect(`/admin/login?next=${encodeURIComponent("/config")}`, 302);
  }
  return renderStudioResponse(c, "config");
});

// ===== PROTECTED ADMIN APIS (COOKIE OR CF ACCESS ONLY — NO ?password=!) =====

async function requireRole(
  c: any,
  allowedRoles: Array<"admin" | "uploader">,
) {
  const session = await getAuthenticatedSession(c.req.raw, c.env);
  if (!session) {
    return { error: c.json({ error: "Unauthorized" }, 401), session: null };
  }
  if (!allowedRoles.includes(session.role)) {
    return { error: c.json({ error: "Forbidden" }, 403), session: null };
  }
  return { error: null, session };
}

async function verifyAdminCsrf(c: any, session: AdminSession): Promise<Response | null> {
  const secFetchSite = (c.req.header("sec-fetch-site") || "").toLowerCase();
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return c.json({ error: "Forbidden (cross-site request blocked)" }, 403);
  }

  const allowedOrigins = new Set([
    new URL(c.req.url).origin,
    resolveCanonicalBaseUrl(c.env, c.req.raw),
  ]);

  const originHeader = c.req.header("origin");
  if (originHeader) {
    try {
      if (!allowedOrigins.has(new URL(originHeader).origin)) {
        return c.json({ error: "Forbidden (origin mismatch)" }, 403);
      }
    } catch {
      return c.json({ error: "Forbidden (invalid origin)" }, 403);
    }
  } else {
    const refererHeader = c.req.header("referer");
    if (refererHeader) {
      try {
        if (!allowedOrigins.has(new URL(refererHeader).origin)) {
          return c.json({ error: "Forbidden (referer mismatch)" }, 403);
        }
      } catch {
        return c.json({ error: "Forbidden (invalid referer)" }, 403);
      }
    }
  }

  const csrfHeader = c.req.header("x-csrf-token") || "";
  if (csrfHeader) {
    const valid = await verifyCsrfToken(csrfHeader, session, c.env);
    if (!valid) {
      return c.json({ error: "Forbidden (invalid CSRF token)" }, 403);
    }
  } else {
    const contentType = (c.req.header("content-type") || "").toLowerCase();
    const isFormRequest =
      contentType.includes("application/x-www-form-urlencoded") ||
      contentType.includes("multipart/form-data") ||
      contentType.includes("text/plain");
    if (isFormRequest) {
      return c.json({ error: "Forbidden (missing CSRF token)" }, 403);
    }
  }

  return null;
}

app.post("/api/posts", async (c) => {
  const auth = await requireRole(c, ["admin"]);
  if (auth.error) return auth.error;

  const body = (await c.req.json().catch(() => ({}))) as {
    title?: string;
    content?: string;
    content_type?: "html" | "text";
    syndicate?: boolean;
  };

  const title = (body.title || "").trim();
  const rawContent = body.content || "";
  if (!title || !rawContent.trim()) {
    return c.json({ error: "Title and content are required" }, 400);
  }

  const contentType = body.content_type === "text" ? "text" : "html";
  const cleanContent =
    contentType === "html" || isHTML(rawContent)
      ? sanitizeHtml(rawContent)
      : sanitizeHtml(textToHTML(rawContent));

  const config = await getBlogConfig(c.env.DB);
  const slug = await generateUniqueSlug(c.env.DB, slugify(title));
  const canonicalBase = resolveCanonicalBaseUrl(c.env, c.req.raw);
  const authorEmail =
    c.env.ALLOWED_EMAIL_ADDRESSES?.split(",")[0]?.trim() || "blog@posthero.us";

  const post = await createPost(c.env.DB, {
    title,
    slug,
    content: cleanContent,
    content_type: "html",
    author_email: authorEmail,
    author_name: config.author_name || "Admin",
  });

  if (body.syndicate !== false) {
    syndicatePostInBackground(c, c.env, post, canonicalBase);
  }

  logInfo("admin_post_created", { slug: post.slug });
  return c.json({ success: true, post }, 201);
});

app.put("/api/posts/:slug", async (c) => {
  const auth = await requireRole(c, ["admin"]);
  if (auth.error) return auth.error;

  const slug = c.req.param("slug");
  const existing = await getPostBySlug(c.env.DB, slug);
  if (!existing) {
    return c.json({ error: "Post not found" }, 404);
  }

  const body = (await c.req.json().catch(() => ({}))) as {
    title?: string;
    content?: string;
    content_type?: "html" | "text";
  };

  const updates: { title?: string; content?: string; content_type?: "html" | "text" } = {};
  if (body.title !== undefined) updates.title = body.title.trim();
  if (body.content_type !== undefined) updates.content_type = body.content_type;
  if (body.content !== undefined) {
    const mode = body.content_type ?? existing.content_type;
    updates.content =
      mode === "html" || isHTML(body.content)
        ? sanitizeHtml(body.content)
        : sanitizeHtml(textToHTML(body.content));
    updates.content_type = "html";
  }

  const updated = await updatePost(c.env.DB, slug, updates);
  return c.json({ success: true, message: "Post updated successfully", post: updated });
});

app.delete("/api/posts/:slug", async (c) => {
  const auth = await requireRole(c, ["admin"]);
  if (auth.error) return auth.error;

  const slug = c.req.param("slug");
  const deleted = await deletePost(c.env.DB, slug);
  if (!deleted) {
    return c.json({ error: "Post not found" }, 404);
  }
  return c.json({ success: true, message: "Post deleted successfully" });
});

app.delete("/api/posts/author/:email", async (c) => {
  const auth = await requireRole(c, ["admin"]);
  if (auth.error) return auth.error;

  const authorEmail = c.req.param("email");
  const deletedCount = await deletePostsByAuthorEmail(c.env.DB, authorEmail);
  return c.json({
    success: true,
    message: `Successfully deleted ${deletedCount} posts by ${authorEmail}`,
    deletedCount,
  });
});

app.post("/api/drafts/:id/publish", async (c) => {
  const auth = await requireRole(c, ["admin"]);
  if (auth.error) return auth.error;

  const id = Number.parseInt(c.req.param("id"), 10);
  if (!Number.isFinite(id)) return c.json({ error: "Invalid draft ID" }, 400);

  const draft = await getDraftPostById(c.env.DB, id);
  if (!draft) return c.json({ error: "Draft not found" }, 404);

  await markEmailVerified(c.env.DB, draft.verification_token);
  const post = await publishDraftPost(c.env.DB, draft.verification_token);
  const canonicalBase = resolveCanonicalBaseUrl(c.env, c.req.raw);
  syndicatePostInBackground(c, c.env, post, canonicalBase);

  return c.json({ success: true, post });
});

app.delete("/api/drafts/:id", async (c) => {
  const auth = await requireRole(c, ["admin"]);
  if (auth.error) return auth.error;

  const id = Number.parseInt(c.req.param("id"), 10);
  if (!Number.isFinite(id)) return c.json({ error: "Invalid draft ID" }, 400);

  const deleted = await deleteDraftById(c.env.DB, id);
  if (!deleted) return c.json({ error: "Draft not found" }, 404);
  return c.json({ success: true });
});

app.get("/api/config", async (c) => {
  const auth = await requireRole(c, ["admin"]);
  if (auth.error) return auth.error;
  const config = await getBlogConfig(c.env.DB);
  return c.json(config);
});

app.post("/api/config", async (c) => {
  const auth = await requireRole(c, ["admin"]);
  if (auth.error) return auth.error;

  const configData = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!configData || typeof configData !== "object") {
    return c.json({ error: "Invalid configuration payload" }, 400);
  }

  for (const [key, value] of Object.entries(configData)) {
    const strVal =
      typeof value === "boolean"
        ? value
          ? "true"
          : "false"
        : typeof value === "number"
          ? String(value)
          : String(value ?? "");
    await updateConfigValue(c.env.DB, key, strVal, auth.session?.sub || "admin");
  }

  return c.json({ success: true });
});

app.post("/api/images/upload", async (c) => {
  const auth = await requireRole(c, ["admin", "uploader"]);
  if (auth.error) return auth.error;

  const form = await c.req.formData();
  const file = form.get("image");
  const altText = form.get("altText");
  const postSlug = form.get("postSlug");

  if (!(file instanceof File)) {
    return c.json({ error: "No image file provided" }, 400);
  }

  try {
    const image = await storeImageFromFile(
      c.env,
      file,
      auth.session?.sub || "studio",
      {
        altText: typeof altText === "string" ? altText : undefined,
        postSlug: typeof postSlug === "string" && postSlug ? postSlug : undefined,
      },
    );
    const canonicalBase = resolveCanonicalBaseUrl(c.env, c.req.raw);
    return c.json({
      success: true,
      image: {
        id: image.id,
        filename: image.filename,
        originalFilename: image.original_filename,
        url: getImageUrl(image.filename, canonicalBase),
        mimeType: image.mime_type,
        fileSize: image.file_size,
        altText: image.alt_text,
        postSlug: image.post_slug,
        createdAt: image.created_at,
      },
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Failed to upload image";
    return c.json({ error: msg }, 400);
  }
});

app.get("/api/images", async (c) => {
  const auth = await requireRole(c, ["admin", "uploader"]);
  if (auth.error) return auth.error;

  const limit = Math.min(200, Math.max(1, Number.parseInt(c.req.query("limit") || "50", 10) || 50));
  const offset = Math.max(0, Number.parseInt(c.req.query("offset") || "0", 10) || 0);
  const images = await getAllImages(c.env.DB, limit, offset);
  const canonicalBase = resolveCanonicalBaseUrl(c.env, c.req.raw);

  return c.json({
    images: images.map((img) => ({
      id: img.id,
      filename: img.filename,
      originalFilename: img.original_filename,
      url: getImageUrl(img.filename, canonicalBase),
      mimeType: img.mime_type,
      fileSize: img.file_size,
      altText: img.alt_text,
      postSlug: img.post_slug,
      uploadedByEmail: img.uploaded_by_email,
      createdAt: img.created_at,
    })),
    pagination: {
      limit,
      offset,
      hasMore: images.length === limit,
    },
  });
});

app.get("/api/images/user/:email", async (c) => {
  const auth = await requireRole(c, ["admin", "uploader"]);
  if (auth.error) return auth.error;

  const email = c.req.param("email");
  const images = await getImagesByUser(c.env.DB, email);
  const canonicalBase = resolveCanonicalBaseUrl(c.env, c.req.raw);

  return c.json({
    images: images.map((img) => ({
      id: img.id,
      filename: img.filename,
      originalFilename: img.original_filename,
      url: getImageUrl(img.filename, canonicalBase),
      mimeType: img.mime_type,
      fileSize: img.file_size,
      altText: img.alt_text,
      postSlug: img.post_slug,
      createdAt: img.created_at,
    })),
  });
});

app.delete("/api/images/:filename", async (c) => {
  const auth = await requireRole(c, ["admin", "uploader"]);
  if (auth.error) return auth.error;

  const filename = c.req.param("filename");
  const deleted = await deleteImageCompletely(c.env, filename);
  if (!deleted) {
    return c.json({ error: "Image not found" }, 404);
  }
  return c.json({ success: true, message: "Image deleted successfully" });
});

app.get("/api/admin/overview", async (c) => {
  const auth = await requireRole(c, ["admin"]);
  if (auth.error) return auth.error;

  const [drafts, webmentions, followers, syndicationLogs] = await Promise.all([
    getPendingDrafts(c.env.DB),
    getAllWebmentions(c.env.DB, 100),
    getAllFollowers(c.env.DB),
    getRecentSyndicationLogs(c.env.DB, 50),
  ]);

  return c.json({ drafts, webmentions, followers, syndicationLogs });
});

app.get("/api/webmentions", async (c) => {
  const auth = await requireRole(c, ["admin"]);
  if (auth.error) return auth.error;

  const webmentions = await getAllWebmentions(c.env.DB, 100);
  return c.json({ webmentions });
});

app.post("/api/webmentions/:id/approve", async (c) => {
  const auth = await requireRole(c, ["admin"]);
  if (auth.error || !auth.session) return auth.error;
  const csrfError = await verifyAdminCsrf(c, auth.session);
  if (csrfError) return csrfError;

  const id = Number.parseInt(c.req.param("id"), 10);
  if (!Number.isFinite(id) || id <= 0) return c.json({ error: "Invalid webmention ID" }, 400);

  const updated = await updateWebmentionStatus(c.env.DB, id, "approved");
  if (!updated) return c.json({ error: "Webmention not found" }, 404);
  return c.json({ success: true, status: "approved" });
});

app.post("/api/webmentions/:id/reject", async (c) => {
  const auth = await requireRole(c, ["admin"]);
  if (auth.error || !auth.session) return auth.error;
  const csrfError = await verifyAdminCsrf(c, auth.session);
  if (csrfError) return csrfError;

  const id = Number.parseInt(c.req.param("id"), 10);
  if (!Number.isFinite(id) || id <= 0) return c.json({ error: "Invalid webmention ID" }, 400);

  const updated = await updateWebmentionStatus(c.env.DB, id, "rejected");
  if (!updated) return c.json({ error: "Webmention not found" }, 404);
  return c.json({ success: true, status: "rejected" });
});

app.delete("/api/webmentions/:id", async (c) => {
  const auth = await requireRole(c, ["admin"]);
  if (auth.error || !auth.session) return auth.error;
  const csrfError = await verifyAdminCsrf(c, auth.session);
  if (csrfError) return csrfError;

  const id = Number.parseInt(c.req.param("id"), 10);
  if (!Number.isFinite(id) || id <= 0) return c.json({ error: "Invalid webmention ID" }, 400);

  const deleted = await deleteWebmentionById(c.env.DB, id);
  if (!deleted) return c.json({ error: "Webmention not found" }, 404);
  return c.json({ success: true });
});

// ===== HEALTH & 404 =====

app.get("/health", (c) => {
  return c.json({
    status: "ok",
    service: "postherous",
    timestamp: new Date().toISOString(),
  });
});

app.notFound(async (c) => {
  if (c.req.path.startsWith("/api/")) {
    return c.json({ error: "Not found" }, 404);
  }
  const canonicalBase = resolveCanonicalBaseUrl(c.env, c.req.raw);
  const config = await getBlogConfig(c.env.DB);
  return c.html(renderNotFoundPage(canonicalBase, config), 404);
});

export default {
  fetch: app.fetch,
  email: handleInboundEmail,
} satisfies ExportedHandler<WorkerEnv>;
