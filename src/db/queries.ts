import type {
  ActivityPubActivityRow,
  ActivityPubFollower,
  ArchiveBucket,
  BlogConfig,
  BlogConfigRow,
  BlogImage,
  BlogPost,
  CreateDraftPostData,
  CreateImageData,
  CreatePostData,
  DraftPost,
  EmailVerification,
  SyndicationLog,
  Webmention,
  WebmentionStatus,
  WebSubSubscription,
} from "../types.ts";
import { generateSecureHex } from "../lib/utils.ts";

// ===== POSTS =====

export async function createPost(db: D1Database, data: CreatePostData): Promise<BlogPost> {
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO blog_posts_v1 (
        title, slug, content, content_type, author_email, author_name, published_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      data.title,
      data.slug,
      data.content,
      data.content_type,
      data.author_email,
      data.author_name ?? null,
      now,
      now,
      now,
    )
    .run();

  const post = await getPostBySlug(db, data.slug);
  if (!post) throw new Error("Failed to create post");
  return post;
}

export async function getPostBySlug(db: D1Database, slug: string): Promise<BlogPost | null> {
  return await db
    .prepare(`SELECT * FROM blog_posts_v1 WHERE slug = ?`)
    .bind(slug)
    .first<BlogPost>();
}

export async function getAllPosts(db: D1Database, limit = 50, offset = 0): Promise<BlogPost[]> {
  const { results } = await db
    .prepare(
      `SELECT * FROM blog_posts_v1
       ORDER BY published_at DESC, id DESC
       LIMIT ? OFFSET ?`,
    )
    .bind(limit, offset)
    .all<BlogPost>();
  return results;
}

export async function getPostCount(db: D1Database): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS count FROM blog_posts_v1`)
    .first<{ count: number }>();
  return Number(row?.count ?? 0);
}

export async function getRecentPosts(db: D1Database, limit = 20): Promise<BlogPost[]> {
  return getAllPosts(db, limit, 0);
}

export async function getAdjacentPosts(
  db: D1Database,
  publishedAt: string,
  id: number,
): Promise<{ newer: Pick<BlogPost, "slug" | "title"> | null; older: Pick<BlogPost, "slug" | "title"> | null }> {
  const [newer, older] = await Promise.all([
    db
      .prepare(
        `SELECT slug, title FROM blog_posts_v1
         WHERE published_at > ? OR (published_at = ? AND id > ?)
         ORDER BY published_at ASC, id ASC
         LIMIT 1`,
      )
      .bind(publishedAt, publishedAt, id)
      .first<Pick<BlogPost, "slug" | "title">>(),
    db
      .prepare(
        `SELECT slug, title FROM blog_posts_v1
         WHERE published_at < ? OR (published_at = ? AND id < ?)
         ORDER BY published_at DESC, id DESC
         LIMIT 1`,
      )
      .bind(publishedAt, publishedAt, id)
      .first<Pick<BlogPost, "slug" | "title">>(),
  ]);
  return { newer: newer ?? null, older: older ?? null };
}

/**
 * Full-text multi-term search across title, content, and author_name.
 */
export async function searchPosts(db: D1Database, rawQuery: string, limit = 30): Promise<BlogPost[]> {
  const tokens = rawQuery
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/[%_\\]/g, "\\$&"))
    .filter((t) => t.length > 0)
    .slice(0, 8);

  if (tokens.length === 0) return [];

  const whereClauses = tokens.map(
    () => `(title LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\' OR COALESCE(author_name, '') LIKE ? ESCAPE '\\')`,
  );
  const rankExpr = tokens
    .map(() => `(CASE WHEN title LIKE ? ESCAPE '\\' THEN 3 ELSE 0 END)`)
    .join(" + ");

  const params: unknown[] = [];
  for (const token of tokens) {
    const pattern = `%${token}%`;
    params.push(pattern);
  }
  for (const token of tokens) {
    const pattern = `%${token}%`;
    params.push(pattern, pattern, pattern);
  }
  params.push(limit);

  const sql = `
    SELECT *, (${rankExpr}) AS match_score
    FROM blog_posts_v1
    WHERE ${whereClauses.join(" AND ")}
    ORDER BY match_score DESC, published_at DESC
    LIMIT ?
  `;
  const { results } = await db.prepare(sql).bind(...params).all<BlogPost>();
  return results;
}

export async function getArchiveBuckets(db: D1Database): Promise<ArchiveBucket[]> {
  const { results } = await db
    .prepare(
      `SELECT substr(published_at, 1, 4) AS year,
              substr(published_at, 6, 2) AS month,
              COUNT(*) AS count
       FROM blog_posts_v1
       GROUP BY year, month
       ORDER BY year DESC, month DESC`,
    )
    .all<ArchiveBucket>();
  return results;
}

export async function getPostsByArchive(
  db: D1Database,
  year: string,
  month?: string,
): Promise<BlogPost[]> {
  const prefix = month ? `${year}-${month.padStart(2, "0")}%` : `${year}-%`;
  const { results } = await db
    .prepare(
      `SELECT * FROM blog_posts_v1
       WHERE published_at LIKE ?
       ORDER BY published_at DESC, id DESC`,
    )
    .bind(prefix)
    .all<BlogPost>();
  return results;
}

export async function slugExists(db: D1Database, slug: string): Promise<boolean> {
  const [postRow, draftRow] = await Promise.all([
    db.prepare(`SELECT 1 AS found FROM blog_posts_v1 WHERE slug = ? LIMIT 1`).bind(slug).first(),
    db.prepare(`SELECT 1 AS found FROM draft_posts_v1 WHERE slug = ? LIMIT 1`).bind(slug).first(),
  ]);
  return Boolean(postRow || draftRow);
}

export async function generateUniqueSlug(db: D1Database, baseSlug: string): Promise<string> {
  let slug = baseSlug;
  let counter = 1;
  while (await slugExists(db, slug)) {
    slug = `${baseSlug}-${counter}`;
    counter++;
  }
  return slug;
}

export async function updatePost(
  db: D1Database,
  slug: string,
  updates: Partial<Pick<BlogPost, "title" | "content" | "content_type">>,
): Promise<BlogPost | null> {
  const setParts: string[] = [];
  const values: unknown[] = [];

  if (updates.title !== undefined) {
    setParts.push("title = ?");
    values.push(updates.title);
  }
  if (updates.content !== undefined) {
    setParts.push("content = ?");
    values.push(updates.content);
  }
  if (updates.content_type !== undefined) {
    setParts.push("content_type = ?");
    values.push(updates.content_type);
  }

  if (setParts.length === 0) return getPostBySlug(db, slug);

  setParts.push("updated_at = ?");
  values.push(new Date().toISOString());
  values.push(slug);

  await db
    .prepare(`UPDATE blog_posts_v1 SET ${setParts.join(", ")} WHERE slug = ?`)
    .bind(...values)
    .run();

  return getPostBySlug(db, slug);
}

export async function deletePost(db: D1Database, slug: string): Promise<boolean> {
  await db.prepare(`UPDATE blog_images_v1 SET post_slug = NULL WHERE post_slug = ?`).bind(slug).run();
  await db.prepare(`DELETE FROM activitypub_activities_v1 WHERE post_slug = ?`).bind(slug).run();
  try {
    await db.prepare(`DELETE FROM webmentions WHERE post_slug = ?`).bind(slug).run();
  } catch {
    // Non-fatal if migration 0002 has not been applied yet
  }
  const res = await db.prepare(`DELETE FROM blog_posts_v1 WHERE slug = ?`).bind(slug).run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function deletePostsByAuthorEmail(db: D1Database, authorEmail: string): Promise<number> {
  const { results } = await db
    .prepare(`SELECT slug FROM blog_posts_v1 WHERE author_email = ?`)
    .bind(authorEmail)
    .all<{ slug: string }>();

  for (const row of results) {
    await db.prepare(`UPDATE blog_images_v1 SET post_slug = NULL WHERE post_slug = ?`).bind(row.slug).run();
    await db.prepare(`DELETE FROM activitypub_activities_v1 WHERE post_slug = ?`).bind(row.slug).run();
    try {
      await db.prepare(`DELETE FROM webmentions WHERE post_slug = ?`).bind(row.slug).run();
    } catch {
      // Non-fatal if migration 0002 has not been applied yet
    }
  }

  const res = await db.prepare(`DELETE FROM blog_posts_v1 WHERE author_email = ?`).bind(authorEmail).run();
  return res.meta?.changes ?? 0;
}

// ===== DRAFTS & EMAIL VERIFICATIONS =====

export async function createDraftPost(db: D1Database, data: CreateDraftPostData): Promise<DraftPost> {
  await db
    .prepare(
      `INSERT INTO draft_posts_v1 (
        title, slug, content, content_type, author_email, author_name, verification_token, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      data.title,
      data.slug,
      data.content,
      data.content_type,
      data.author_email,
      data.author_name ?? null,
      data.verification_token,
      data.expires_at,
    )
    .run();

  const draft = await getDraftPostByToken(db, data.verification_token);
  if (!draft) throw new Error("Failed to create draft post");
  return draft;
}

export async function getDraftPostByToken(db: D1Database, token: string): Promise<DraftPost | null> {
  return await db
    .prepare(`SELECT * FROM draft_posts_v1 WHERE verification_token = ?`)
    .bind(token)
    .first<DraftPost>();
}

export async function getDraftPostById(db: D1Database, id: number): Promise<DraftPost | null> {
  return await db
    .prepare(`SELECT * FROM draft_posts_v1 WHERE id = ?`)
    .bind(id)
    .first<DraftPost>();
}

export async function getPendingDrafts(db: D1Database): Promise<DraftPost[]> {
  const now = new Date().toISOString();
  const { results } = await db
    .prepare(`SELECT * FROM draft_posts_v1 WHERE expires_at >= ? ORDER BY created_at DESC LIMIT 50`)
    .bind(now)
    .all<DraftPost>();
  return results;
}

export async function publishDraftPost(db: D1Database, token: string): Promise<BlogPost> {
  const draft = await getDraftPostByToken(db, token);
  if (!draft) throw new Error("Draft post not found");
  if (new Date(draft.expires_at) < new Date()) throw new Error("Draft post has expired");

  const finalSlug = await ensureAvailablePostSlug(db, draft.slug);
  const post = await createPost(db, {
    title: draft.title,
    slug: finalSlug,
    content: draft.content,
    content_type: draft.content_type,
    author_email: draft.author_email,
    author_name: draft.author_name,
  });

  if (finalSlug !== draft.slug) {
    await db
      .prepare(`UPDATE blog_images_v1 SET post_slug = ? WHERE post_slug = ?`)
      .bind(finalSlug, draft.slug)
      .run();
  }

  await db.prepare(`DELETE FROM email_verifications_v1 WHERE draft_post_id = ?`).bind(draft.id).run();
  await db.prepare(`DELETE FROM draft_posts_v1 WHERE id = ?`).bind(draft.id).run();

  return post;
}

async function ensureAvailablePostSlug(db: D1Database, desiredSlug: string): Promise<string> {
  let slug = desiredSlug;
  let counter = 1;
  while (await getPostBySlug(db, slug)) {
    slug = `${desiredSlug}-${counter}`;
    counter++;
  }
  return slug;
}

export async function deleteDraftById(db: D1Database, id: number): Promise<boolean> {
  await db.prepare(`DELETE FROM email_verifications_v1 WHERE draft_post_id = ?`).bind(id).run();
  const res = await db.prepare(`DELETE FROM draft_posts_v1 WHERE id = ?`).bind(id).run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function cleanupExpiredDrafts(db: D1Database): Promise<number> {
  const now = new Date().toISOString();
  const { results } = await db
    .prepare(`SELECT id FROM draft_posts_v1 WHERE expires_at < ?`)
    .bind(now)
    .all<{ id: number }>();

  for (const row of results) {
    await db.prepare(`DELETE FROM email_verifications_v1 WHERE draft_post_id = ?`).bind(row.id).run();
  }
  const res = await db.prepare(`DELETE FROM draft_posts_v1 WHERE expires_at < ?`).bind(now).run();
  return res.meta?.changes ?? 0;
}

export async function createEmailVerification(
  db: D1Database,
  email: string,
  token: string,
  draftPostId: number,
  expiresAt: string,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO email_verifications_v1 (email, token, draft_post_id, expires_at)
       VALUES (?, ?, ?, ?)`,
    )
    .bind(email, token, draftPostId, expiresAt)
    .run();
}

export async function getEmailVerificationByToken(
  db: D1Database,
  token: string,
): Promise<EmailVerification | null> {
  return await db
    .prepare(`SELECT * FROM email_verifications_v1 WHERE token = ?`)
    .bind(token)
    .first<EmailVerification>();
}

export async function markEmailVerified(db: D1Database, token: string): Promise<void> {
  await db
    .prepare(`UPDATE email_verifications_v1 SET verified_at = datetime('now') WHERE token = ?`)
    .bind(token)
    .run();
}

// ===== WEBSUB =====

export async function addWebSubSubscription(
  db: D1Database,
  callbackUrl: string,
  topicUrl: string,
  leaseSeconds?: number,
  secret?: string,
): Promise<void> {
  const expiresAt = leaseSeconds ? new Date(Date.now() + leaseSeconds * 1000).toISOString() : null;
  await db
    .prepare(
      `INSERT OR REPLACE INTO websub_subscriptions_v1
       (callback_url, topic_url, lease_seconds, secret, verified_at, expires_at)
       VALUES (?, ?, ?, ?, datetime('now'), ?)`,
    )
    .bind(callbackUrl, topicUrl, leaseSeconds ?? null, secret ?? null, expiresAt)
    .run();
}

export async function removeWebSubSubscription(db: D1Database, callbackUrl: string): Promise<void> {
  await db
    .prepare(`DELETE FROM websub_subscriptions_v1 WHERE callback_url = ?`)
    .bind(callbackUrl)
    .run();
}

export async function getActiveWebSubSubscriptions(db: D1Database): Promise<WebSubSubscription[]> {
  const { results } = await db
    .prepare(
      `SELECT * FROM websub_subscriptions_v1
       WHERE verified_at IS NOT NULL
         AND (expires_at IS NULL OR expires_at > datetime('now'))`,
    )
    .all<WebSubSubscription>();
  return results;
}

// ===== ACTIVITYPUB FOLLOWERS & ACTIVITIES =====

export async function addFollower(
  db: D1Database,
  actorId: string,
  actorData: {
    username?: string | null;
    displayName?: string | null;
    domain?: string | null;
    inbox?: string | null;
    sharedInbox?: string | null;
    iconUrl?: string | null;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO activitypub_followers_v1
       (actor_id, actor_username, actor_display_name, actor_domain, actor_inbox, actor_shared_inbox, actor_icon_url, last_activity_at, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), 1)
       ON CONFLICT(actor_id) DO UPDATE SET
         actor_username = excluded.actor_username,
         actor_display_name = excluded.actor_display_name,
         actor_domain = excluded.actor_domain,
         actor_inbox = excluded.actor_inbox,
         actor_shared_inbox = excluded.actor_shared_inbox,
         actor_icon_url = excluded.actor_icon_url,
         last_activity_at = datetime('now'),
         is_active = 1`,
    )
    .bind(
      actorId,
      actorData.username ?? null,
      actorData.displayName ?? null,
      actorData.domain ?? null,
      actorData.inbox ?? null,
      actorData.sharedInbox ?? null,
      actorData.iconUrl ?? null,
    )
    .run();
}

export async function removeFollower(db: D1Database, actorId: string): Promise<void> {
  await db
    .prepare(
      `UPDATE activitypub_followers_v1
       SET is_active = 0, last_activity_at = datetime('now')
       WHERE actor_id = ?`,
    )
    .bind(actorId)
    .run();
}

export async function getActiveFollowers(db: D1Database): Promise<ActivityPubFollower[]> {
  const { results } = await db
    .prepare(
      `SELECT * FROM activitypub_followers_v1
       WHERE is_active = 1
       ORDER BY followed_at DESC`,
    )
    .all<ActivityPubFollower>();
  return results;
}

export async function getAllFollowers(db: D1Database): Promise<ActivityPubFollower[]> {
  const { results } = await db
    .prepare(
      `SELECT * FROM activitypub_followers_v1
       ORDER BY is_active DESC, followed_at DESC`,
    )
    .all<ActivityPubFollower>();
  return results;
}

export async function getFollowerCount(db: D1Database): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS count FROM activitypub_followers_v1 WHERE is_active = 1`)
    .first<{ count: number }>();
  return Number(row?.count ?? 0);
}

export async function storeActivity(
  db: D1Database,
  activityId: string,
  activityType: string,
  actorId: string,
  objectId?: string | null,
  objectType?: string | null,
  postSlug?: string | null,
  activityData?: unknown,
): Promise<void> {
  await db
    .prepare(
      `INSERT OR REPLACE INTO activitypub_activities_v1
       (activity_id, activity_type, actor_id, object_id, object_type, post_slug, activity_data, processed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
    )
    .bind(
      activityId,
      activityType,
      actorId,
      objectId ?? null,
      objectType ?? null,
      postSlug ?? null,
      activityData ? JSON.stringify(activityData) : null,
    )
    .run();
}

export async function activityExists(db: D1Database, activityId: string): Promise<boolean> {
  const row = await db
    .prepare(`SELECT 1 AS found FROM activitypub_activities_v1 WHERE activity_id = ? LIMIT 1`)
    .bind(activityId)
    .first();
  return Boolean(row);
}

export async function getPostActivityCounts(
  db: D1Database,
  postSlug: string,
): Promise<{ likes: number; shares: number; replies: number }> {
  const { results } = await db
    .prepare(
      `SELECT activity_type, COUNT(*) AS count
       FROM activitypub_activities_v1
       WHERE post_slug = ?
       GROUP BY activity_type`,
    )
    .bind(postSlug)
    .all<{ activity_type: string; count: number }>();

  const counts = { likes: 0, shares: 0, replies: 0 };
  for (const row of results) {
    if (row.activity_type === "Like") counts.likes = Number(row.count);
    else if (row.activity_type === "Announce") counts.shares = Number(row.count);
    else if (row.activity_type === "Create") counts.replies = Number(row.count);
  }
  return counts;
}

export async function getPostReplies(db: D1Database, postSlug: string): Promise<ActivityPubActivityRow[]> {
  const { results } = await db
    .prepare(
      `SELECT * FROM activitypub_activities_v1
       WHERE post_slug = ? AND activity_type = 'Create'
       ORDER BY received_at ASC
       LIMIT 50`,
    )
    .bind(postSlug)
    .all<ActivityPubActivityRow>();
  return results;
}

export async function getRecentActivities(db: D1Database, limit = 50): Promise<ActivityPubActivityRow[]> {
  const { results } = await db
    .prepare(`SELECT * FROM activitypub_activities_v1 ORDER BY received_at DESC LIMIT ?`)
    .bind(limit)
    .all<ActivityPubActivityRow>();
  return results;
}

// ===== IMAGES =====

export async function createImage(db: D1Database, data: CreateImageData): Promise<BlogImage> {
  await db
    .prepare(
      `INSERT INTO blog_images_v1 (
        filename, original_filename, mime_type, file_size, width, height,
        alt_text, post_slug, uploaded_by_email, blob_key
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      data.filename,
      data.original_filename,
      data.mime_type,
      data.file_size,
      data.width ?? null,
      data.height ?? null,
      data.alt_text ?? null,
      data.post_slug ?? null,
      data.uploaded_by_email,
      data.blob_key,
    )
    .run();

  const img = await getImageByFilename(db, data.filename);
  if (!img) throw new Error("Failed to create image record");
  return img;
}

export async function getImageByFilename(db: D1Database, filename: string): Promise<BlogImage | null> {
  return await db
    .prepare(`SELECT * FROM blog_images_v1 WHERE filename = ?`)
    .bind(filename)
    .first<BlogImage>();
}

export async function getImagesByPostSlug(db: D1Database, postSlug: string): Promise<BlogImage[]> {
  const { results } = await db
    .prepare(`SELECT * FROM blog_images_v1 WHERE post_slug = ? ORDER BY created_at ASC`)
    .bind(postSlug)
    .all<BlogImage>();
  return results;
}

export async function getImagesByUser(db: D1Database, email: string): Promise<BlogImage[]> {
  const { results } = await db
    .prepare(`SELECT * FROM blog_images_v1 WHERE uploaded_by_email = ? ORDER BY created_at DESC`)
    .bind(email)
    .all<BlogImage>();
  return results;
}

export async function getAllImages(db: D1Database, limit = 100, offset = 0): Promise<BlogImage[]> {
  const { results } = await db
    .prepare(`SELECT * FROM blog_images_v1 ORDER BY created_at DESC LIMIT ? OFFSET ?`)
    .bind(limit, offset)
    .all<BlogImage>();
  return results;
}

export async function deleteImageRecord(db: D1Database, filename: string): Promise<boolean> {
  const res = await db.prepare(`DELETE FROM blog_images_v1 WHERE filename = ?`).bind(filename).run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function generateUniqueImageFilename(db: D1Database, originalFilename: string): Promise<string> {
  const timestamp = Date.now();
  const randomSuffix = generateSecureHex(4);
  const lastDot = originalFilename.lastIndexOf(".");
  const ext = lastDot > 0 ? originalFilename.slice(lastDot).toLowerCase().replace(/[^a-z0-9.]/g, "") : "";
  const baseName = lastDot > 0 ? originalFilename.slice(0, lastDot) : originalFilename;
  const cleanBase =
    baseName
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "") || "image";

  let filename = `${timestamp}-${randomSuffix}-${cleanBase}${ext}`;
  let counter = 1;
  while (await getImageByFilename(db, filename)) {
    filename = `${timestamp}-${randomSuffix}-${cleanBase}-${counter}${ext}`;
    counter++;
  }
  return filename;
}

// ===== BLOG CONFIGURATION =====

const DEFAULT_CONFIG: BlogConfig = {
  blog_title: "Paul's Email Blog",
  blog_description: "A blog powered by email publishing",
  blog_tagline: "Powered by email publishing",
  blog_footer_text: "Send an email to publish instantly",
  blog_icon: "📧",
  author_name: "Paul Kinlan",
  mastodon_handle: "",
  mastodon_url: "",
  twitter_handle: "",
  github_url: "",
  custom_css: "",
  show_fork_link: true,
  enable_comments: true,
  posts_per_page: 10,
};

export async function getAllConfig(db: D1Database): Promise<BlogConfigRow[]> {
  const { results } = await db
    .prepare(`SELECT * FROM blog_config_v1 ORDER BY config_key`)
    .all<BlogConfigRow>();
  return results;
}

export async function getBlogConfig(db: D1Database): Promise<BlogConfig> {
  const rows = await getAllConfig(db);
  const map = new Map(rows.map((r) => [r.config_key, r.config_value]));
  const perPage = Number.parseInt(map.get("posts_per_page") || String(DEFAULT_CONFIG.posts_per_page), 10);

  return {
    blog_title: map.get("blog_title") || DEFAULT_CONFIG.blog_title,
    blog_description: map.get("blog_description") || DEFAULT_CONFIG.blog_description,
    blog_tagline: map.get("blog_tagline") || DEFAULT_CONFIG.blog_tagline,
    blog_footer_text: map.get("blog_footer_text") || DEFAULT_CONFIG.blog_footer_text,
    blog_icon: map.get("blog_icon") || DEFAULT_CONFIG.blog_icon,
    author_name: map.get("author_name") || DEFAULT_CONFIG.author_name,
    mastodon_handle: map.get("mastodon_handle") ?? "",
    mastodon_url: map.get("mastodon_url") ?? "",
    twitter_handle: map.get("twitter_handle") ?? "",
    github_url: map.get("github_url") ?? "",
    custom_css: map.get("custom_css") ?? "",
    show_fork_link: map.has("show_fork_link") ? map.get("show_fork_link") === "true" : DEFAULT_CONFIG.show_fork_link,
    enable_comments: map.has("enable_comments") ? map.get("enable_comments") === "true" : DEFAULT_CONFIG.enable_comments,
    posts_per_page: Number.isFinite(perPage) && perPage > 0 && perPage <= 100 ? perPage : DEFAULT_CONFIG.posts_per_page,
  };
}

const ALLOWED_CONFIG_KEYS = new Set(Object.keys(DEFAULT_CONFIG));

export async function updateConfigValue(
  db: D1Database,
  key: string,
  value: string | null,
  updatedBy = "admin",
): Promise<void> {
  if (!ALLOWED_CONFIG_KEYS.has(key)) return;
  await db
    .prepare(
      `INSERT INTO blog_config_v1 (config_key, config_value, updated_at, updated_by)
       VALUES (?, ?, datetime('now'), ?)
       ON CONFLICT(config_key) DO UPDATE SET
         config_value = excluded.config_value,
         updated_at = datetime('now'),
         updated_by = excluded.updated_by`,
    )
    .bind(key, value ?? "", updatedBy)
    .run();
}

// ===== SYNDICATION LOGS =====

export async function recordSyndicationLog(
  db: D1Database,
  postSlug: string,
  service: string,
  status: "success" | "failed" | "skipped",
  target?: string | null,
  detail?: string | null,
): Promise<void> {
  try {
    await db
      .prepare(
        `INSERT INTO syndication_logs_v1 (post_slug, service, target, status, detail)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(postSlug, service, target ?? null, status, detail ? detail.slice(0, 500) : null)
      .run();
  } catch {
    // Non-fatal if table does not exist in older local test DBs
  }
}

export async function getRecentSyndicationLogs(db: D1Database, limit = 50): Promise<SyndicationLog[]> {
  try {
    const { results } = await db
      .prepare(`SELECT * FROM syndication_logs_v1 ORDER BY created_at DESC, id DESC LIMIT ?`)
      .bind(limit)
      .all<SyndicationLog>();
    return results;
  } catch {
    return [];
  }
}

// ===== WEBMENTIONS =====

export async function upsertWebmention(
  db: D1Database,
  data: {
    source_url: string;
    target_url: string;
    post_slug: string;
    author_name?: string | null;
    excerpt?: string | null;
    verified_at: string;
  },
): Promise<Webmention> {
  await db
    .prepare(
      `INSERT INTO webmentions (
        source_url, target_url, post_slug, status, author_name, excerpt, verified_at
      ) VALUES (?, ?, ?, 'pending', ?, ?, ?)
      ON CONFLICT(source_url, target_url) DO UPDATE SET
        post_slug = excluded.post_slug,
        status = 'pending',
        author_name = excluded.author_name,
        excerpt = excluded.excerpt,
        verified_at = excluded.verified_at`,
    )
    .bind(
      data.source_url,
      data.target_url,
      data.post_slug,
      data.author_name ?? null,
      data.excerpt ?? null,
      data.verified_at,
    )
    .run();

  const row = await db
    .prepare(`SELECT * FROM webmentions WHERE source_url = ? AND target_url = ?`)
    .bind(data.source_url, data.target_url)
    .first<Webmention>();

  if (!row) throw new Error("Failed to upsert webmention");
  return row;
}

export async function getApprovedWebmentionsByPostSlug(
  db: D1Database,
  postSlug: string,
): Promise<Webmention[]> {
  try {
    const { results } = await db
      .prepare(
        `SELECT * FROM webmentions
         WHERE post_slug = ? AND status = 'approved'
         ORDER BY created_at ASC, id ASC
         LIMIT 100`,
      )
      .bind(postSlug)
      .all<Webmention>();
    return results;
  } catch {
    return [];
  }
}

export async function getAllWebmentions(db: D1Database, limit = 100): Promise<Webmention[]> {
  try {
    const { results } = await db
      .prepare(
        `SELECT * FROM webmentions
         ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, created_at DESC, id DESC
         LIMIT ?`,
      )
      .bind(limit)
      .all<Webmention>();
    return results;
  } catch {
    return [];
  }
}

export async function getWebmentionById(db: D1Database, id: number): Promise<Webmention | null> {
  return await db
    .prepare(`SELECT * FROM webmentions WHERE id = ?`)
    .bind(id)
    .first<Webmention>();
}

export async function updateWebmentionStatus(
  db: D1Database,
  id: number,
  status: WebmentionStatus,
): Promise<boolean> {
  const res = await db
    .prepare(`UPDATE webmentions SET status = ? WHERE id = ?`)
    .bind(status, id)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function deleteWebmentionById(db: D1Database, id: number): Promise<boolean> {
  const res = await db
    .prepare(`DELETE FROM webmentions WHERE id = ?`)
    .bind(id)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}
