import type { ActivityPubFollower, BlogConfig, BlogPost, WorkerEnv } from "../types.ts";
import {
  activityExists,
  addFollower,
  recordSyndicationLog,
  removeFollower,
  getActiveFollowers,
  storeActivity,
} from "../db/queries.ts";
import { sanitizeHtml } from "../lib/html-sanitizer.ts";
import {
  formatISODate,
  logError,
  logInfo,
  resolveActivityPubDomain,
  resolveCanonicalBaseUrl,
  truncateHTML,
} from "../lib/utils.ts";
import {
  createActivityPubHeaders,
  createDigest,
  getPublicKeyPem,
  parseSignatureHeader,
  verifySignatureWithPublicKeyPem,
} from "./http-signatures.ts";

export interface ActivityPubActorDoc {
  id: string;
  type: string;
  preferredUsername?: string;
  name?: string;
  summary?: string;
  inbox?: string;
  outbox?: string;
  followers?: string;
  following?: string;
  url?: string;
  icon?: { type?: string; url: string; mediaType?: string };
  endpoints?: { sharedInbox?: string };
  publicKey?: { id?: string; owner?: string; publicKeyPem?: string };
}

export interface ActivityPubActivity {
  "@context"?: string | string[];
  id: string;
  type: string;
  actor: string | ActivityPubActorDoc;
  object?: string | Record<string, unknown>;
  published?: string;
  to?: string[];
  cc?: string[];
}

function absolutizeImages(html: string, baseUrl: string): string {
  return html.replace(/src="(\/images\/[^"]+)"/g, `src="${baseUrl}$1"`);
}

function buildActorIdSet(env: WorkerEnv, baseUrl: string): Set<string> {
  const canonical = resolveCanonicalBaseUrl(env);
  const apDomain = resolveActivityPubDomain(env);
  return new Set([
    `${baseUrl}/actor`,
    `${canonical}/actor`,
    `https://${apDomain}/actor`,
  ]);
}

function extractPostSlugFromAllowedUrl(rawUrl: string, env: WorkerEnv, baseUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const allowedHosts = new Set([
      new URL(baseUrl).hostname.toLowerCase(),
      new URL(resolveCanonicalBaseUrl(env)).hostname.toLowerCase(),
      resolveActivityPubDomain(env).toLowerCase(),
    ]);
    if (!allowedHosts.has(parsed.hostname.toLowerCase())) {
      return null;
    }
    const match = parsed.pathname.match(/^\/post\/([^/]+)/);
    return match ? decodeURIComponent(match[1]) : null;
  } catch {
    return null;
  }
}

export function buildNoteObject(post: BlogPost, baseUrl: string, replyCount = 0): Record<string, unknown> {
  const postUrl = `${baseUrl}/post/${encodeURIComponent(post.slug)}`;
  const actorId = `${baseUrl}/actor`;
  const cleanHtml = absolutizeImages(sanitizeHtml(post.content), baseUrl);
  const summary = truncateHTML(cleanHtml, 200);
  const published = formatISODate(post.published_at);

  return {
    "@context": "https://www.w3.org/ns/activitystreams",
    type: "Note",
    id: postUrl,
    attributedTo: actorId,
    published,
    url: postUrl,
    to: ["https://www.w3.org/ns/activitystreams#Public"],
    cc: [`${baseUrl}/followers`],
    name: post.title,
    summary,
    content: `<h2>${post.title}</h2>${cleanHtml}<p><a href="${postUrl}">Read more…</a></p>`,
    source: {
      content: post.content,
      mediaType: post.content_type === "html" ? "text/html" : "text/plain",
    },
    tag: [],
    attachment: [],
    sensitive: false,
    replies: {
      type: "Collection",
      id: `${postUrl}/replies`,
      totalItems: replyCount,
      items: [],
    },
  };
}

export async function generateActorDocument(
  env: WorkerEnv,
  config: BlogConfig,
  baseUrl: string,
): Promise<Record<string, unknown>> {
  const publicKeyPem = await getPublicKeyPem(env);
  const canonicalBase = resolveCanonicalBaseUrl(env) || baseUrl;

  return {
    "@context": [
      "https://www.w3.org/ns/activitystreams",
      "https://w3id.org/security/v1",
    ],
    type: "Person",
    id: `${baseUrl}/actor`,
    preferredUsername: "blog",
    name: config.blog_title || "Email Blog",
    summary: config.blog_description || "A blog powered by email publishing. Follow for updates on new posts!",
    url: `${baseUrl}/`,
    inbox: `${baseUrl}/inbox`,
    outbox: `${baseUrl}/outbox`,
    followers: `${baseUrl}/followers`,
    following: `${baseUrl}/following`,
    icon: {
      type: "Image",
      mediaType: "image/png",
      url: `${canonicalBase}/images/1752442753496-q8omo6-logo-small.png`,
    },
    image: {
      type: "Image",
      mediaType: "image/jpeg",
      url: `${canonicalBase}/images/1752443393121-bb51qa-logo-header.jpg`,
    },
    discoverable: true,
    indexable: true,
    memorial: false,
    attachment: [
      {
        type: "PropertyValue",
        name: "Blog Type",
        value: "Email-to-Publish",
      },
      {
        type: "PropertyValue",
        name: "Platform",
        value: "Cloudflare Workers",
      },
      {
        type: "PropertyValue",
        name: "RSS Feed",
        value: `<a href="${baseUrl}/rss" rel="me nofollow noopener noreferrer" target="_blank">RSS</a>`,
      },
    ],
    publicKey: {
      id: `${baseUrl}/actor#main-key`,
      owner: `${baseUrl}/actor`,
      publicKeyPem,
    },
  };
}

export function buildOutboxResponse(posts: BlogPost[], baseUrl: string, pageParam?: string): Record<string, unknown> {
  const limit = 20;
  const totalItems = posts.length;

  if (!pageParam) {
    return {
      "@context": "https://www.w3.org/ns/activitystreams",
      type: "OrderedCollection",
      id: `${baseUrl}/outbox`,
      totalItems,
      first: totalItems > 0 ? `${baseUrl}/outbox?page=1` : undefined,
      last: totalItems > 0 ? `${baseUrl}/outbox?page=${Math.ceil(totalItems / limit)}` : undefined,
    };
  }

  const page = Math.max(1, Number.parseInt(pageParam, 10) || 1);
  const offset = (page - 1) * limit;
  const pagePosts = posts.slice(offset, offset + limit);

  return {
    "@context": "https://www.w3.org/ns/activitystreams",
    type: "OrderedCollectionPage",
    id: `${baseUrl}/outbox?page=${page}`,
    partOf: `${baseUrl}/outbox`,
    totalItems,
    next: offset + limit < totalItems ? `${baseUrl}/outbox?page=${page + 1}` : undefined,
    prev: page > 1 ? `${baseUrl}/outbox?page=${page - 1}` : undefined,
    orderedItems: pagePosts.map((post) => {
      const note = buildNoteObject(post, baseUrl);
      return {
        type: "Create",
        id: `${baseUrl}/post/${encodeURIComponent(post.slug)}#create`,
        actor: `${baseUrl}/actor`,
        published: formatISODate(post.published_at),
        to: ["https://www.w3.org/ns/activitystreams#Public"],
        cc: [`${baseUrl}/followers`],
        object: note,
      };
    }),
  };
}

function serializeFollowerActor(follower: ActivityPubFollower): Record<string, unknown> {
  return {
    id: follower.actor_id,
    type: "Person",
    preferredUsername: follower.actor_username || "unknown",
    name: follower.actor_display_name || follower.actor_username || "Unknown User",
    icon: follower.actor_icon_url
      ? { type: "Image", url: follower.actor_icon_url }
      : undefined,
    url: follower.actor_id,
    summary: follower.actor_domain ? `User from ${follower.actor_domain}` : undefined,
    published: follower.followed_at,
  };
}

export function buildFollowersResponse(
  followers: ActivityPubFollower[],
  followerCount: number,
  baseUrl: string,
  pageParam?: string,
): Record<string, unknown> {
  const limit = 20;

  if (!pageParam) {
    return {
      "@context": "https://www.w3.org/ns/activitystreams",
      type: "OrderedCollection",
      id: `${baseUrl}/followers`,
      totalItems: followerCount,
      first: followerCount > 0 ? `${baseUrl}/followers?page=1` : undefined,
      orderedItems: followers.slice(0, limit).map(serializeFollowerActor),
    };
  }

  const page = Math.max(1, Number.parseInt(pageParam, 10) || 1);
  const offset = (page - 1) * limit;
  const pageFollowers = followers.slice(offset, offset + limit);

  return {
    "@context": "https://www.w3.org/ns/activitystreams",
    type: "OrderedCollectionPage",
    id: `${baseUrl}/followers?page=${page}`,
    partOf: `${baseUrl}/followers`,
    totalItems: followerCount,
    next: offset + limit < followers.length ? `${baseUrl}/followers?page=${page + 1}` : undefined,
    prev: page > 1 ? `${baseUrl}/followers?page=${page - 1}` : undefined,
    orderedItems: pageFollowers.map((f) => ({
      ...serializeFollowerActor(f),
      lastActivity: f.last_activity_at,
    })),
  };
}

async function deliverActivityToInbox(
  env: WorkerEnv,
  activity: Record<string, unknown>,
  inboxUrl: string,
  actorBaseUrl: string,
): Promise<void> {
  const body = JSON.stringify(activity);
  const headers = await createActivityPubHeaders(env, "POST", inboxUrl, body, actorBaseUrl);
  const response = await fetch(inboxUrl, {
    method: "POST",
    headers,
    body,
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new Error(`HTTP ${response.status}: ${errText.slice(0, 200)}`);
  }
}

export async function publishToActivityPub(
  env: WorkerEnv,
  post: BlogPost,
  baseUrl: string,
): Promise<{ totalInboxes: number; succeeded: number; failed: number }> {
  const actorId = `${baseUrl}/actor`;
  const postUrl = `${baseUrl}/post/${encodeURIComponent(post.slug)}`;
  const note = buildNoteObject(post, baseUrl);
  const activity = {
    "@context": [
      "https://www.w3.org/ns/activitystreams",
      "https://w3id.org/security/v1",
    ],
    type: "Create",
    id: `${postUrl}#create`,
    actor: actorId,
    object: note,
    published: note.published,
    to: note.to,
    cc: note.cc,
  };

  const followers = await getActiveFollowers(env.DB);
  const inboxSet = new Set<string>();
  for (const follower of followers) {
    const inbox = follower.actor_shared_inbox || follower.actor_inbox;
    if (inbox) inboxSet.add(inbox);
  }

  if (inboxSet.size === 0) {
    await recordSyndicationLog(env.DB, post.slug, "activitypub", "skipped", null, "No active follower inboxes");
    return { totalInboxes: 0, succeeded: 0, failed: 0 };
  }

  const inboxes = Array.from(inboxSet);
  const results = await Promise.allSettled(
    inboxes.map(async (inbox) => {
      await deliverActivityToInbox(env, activity, inbox, baseUrl);
      await recordSyndicationLog(env.DB, post.slug, "activitypub", "success", inbox, "Delivered Create");
      return inbox;
    }),
  );

  let succeeded = 0;
  let failed = 0;
  for (let i = 0; i < results.length; i++) {
    const res = results[i];
    if (res.status === "fulfilled") {
      succeeded++;
    } else {
      failed++;
      const msg = res.reason instanceof Error ? res.reason.message : String(res.reason);
      logError("activitypub_delivery_failed", res.reason, { inbox: inboxes[i], slug: post.slug });
      await recordSyndicationLog(env.DB, post.slug, "activitypub", "failed", inboxes[i], msg);
    }
  }

  logInfo("activitypub_publish_done", {
    slug: post.slug,
    totalInboxes: inboxes.length,
    succeeded,
    failed,
  });

  return { totalInboxes: inboxes.length, succeeded, failed };
}

async function fetchRemoteActor(actorUrl: string): Promise<ActivityPubActorDoc | null> {
  try {
    const res = await fetch(actorUrl, {
      headers: {
        Accept: "application/activity+json, application/ld+json, application/json",
        "User-Agent": "Postherous/2.0 (Cloudflare Workers ActivityPub)",
      },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return null;
    return (await res.json()) as ActivityPubActorDoc;
  } catch {
    return null;
  }
}

async function verifyInboundSignatureIfPresent(
  request: Request,
  rawBody: string,
): Promise<{ valid: boolean; reason?: string }> {
  const digestHeader = request.headers.get("digest");
  if (digestHeader && digestHeader.toLowerCase().startsWith("sha-256=")) {
    const expected = await createDigest(rawBody);
    if (digestHeader.trim() !== expected) {
      return { valid: false, reason: "Digest mismatch" };
    }
  }

  const signatureHeader = request.headers.get("signature");
  if (!signatureHeader) {
    return { valid: true };
  }

  const parsed = parseSignatureHeader(signatureHeader);
  if (!parsed) {
    return { valid: false, reason: "Malformed Signature header" };
  }

  const actorDoc = await fetchRemoteActor(parsed.keyId.split("#")[0]);
  const pem = actorDoc?.publicKey?.publicKeyPem;
  if (!pem) {
    // Allow if remote actor key cannot be fetched transiently, or fail closed if key present and mismatches
    logInfo("activitypub_sig_key_unavailable", { keyId: parsed.keyId });
    return { valid: true };
  }

  const ok = await verifySignatureWithPublicKeyPem(
    request.method,
    request.url,
    request.headers,
    pem,
    signatureHeader,
  );
  return ok ? { valid: true } : { valid: false, reason: "Invalid HTTP signature" };
}

export async function processInboxActivity(
  env: WorkerEnv,
  activity: ActivityPubActivity,
  baseUrl: string,
  options?: { request?: Request; rawBody?: string },
): Promise<{ success: boolean; status: number; message: string }> {
  if (!activity || !activity.id || !activity.type || !activity.actor) {
    return { success: false, status: 400, message: "Invalid ActivityPub activity payload" };
  }

  if (options?.request && options.rawBody !== undefined) {
    const sigCheck = await verifyInboundSignatureIfPresent(options.request, options.rawBody);
    if (!sigCheck.valid) {
      return { success: false, status: 401, message: sigCheck.reason || "Invalid signature" };
    }
  }

  if (await activityExists(env.DB, activity.id)) {
    return { success: true, status: 202, message: "Activity already processed" };
  }

  const actorId = typeof activity.actor === "string" ? activity.actor : activity.actor.id;
  if (!actorId) {
    return { success: false, status: 400, message: "Missing actor ID" };
  }

  const ourActorIds = buildActorIdSet(env, baseUrl);

  switch (activity.type) {
    case "Follow": {
      const targetActor = typeof activity.object === "string" ? activity.object : "";
      if (!ourActorIds.has(targetActor)) {
        return { success: false, status: 400, message: "Follow not directed at our actor" };
      }

      const actorInfo =
        (await fetchRemoteActor(actorId)) ||
        (typeof activity.actor === "object" ? activity.actor : null);
      if (!actorInfo) {
        return { success: false, status: 400, message: "Could not resolve remote actor" };
      }

      let domain = "unknown";
      try {
        domain = new URL(actorId).hostname;
      } catch {
        // ignore
      }

      await addFollower(env.DB, actorId, {
        username: actorInfo.preferredUsername ?? null,
        displayName: actorInfo.name ?? null,
        domain,
        inbox: actorInfo.inbox ?? null,
        sharedInbox: actorInfo.endpoints?.sharedInbox ?? null,
        iconUrl: actorInfo.icon?.url ?? null,
      });

      await storeActivity(env.DB, activity.id, "Follow", actorId, targetActor, "Person", null, activity);

      const targetInbox = actorInfo.endpoints?.sharedInbox || actorInfo.inbox;
      if (targetInbox) {
        const acceptActivity = {
          "@context": "https://www.w3.org/ns/activitystreams",
          id: `${baseUrl}/activities/${crypto.randomUUID()}`,
          type: "Accept",
          actor: `${baseUrl}/actor`,
          object: activity,
          published: new Date().toISOString(),
        };
        try {
          await deliverActivityToInbox(env, acceptActivity, targetInbox, baseUrl);
          logInfo("activitypub_accept_sent", { to: targetInbox, actorId });
        } catch (err) {
          logError("activitypub_accept_failed", err, { to: targetInbox, actorId });
        }
      }

      return { success: true, status: 202, message: "Follow accepted" };
    }

    case "Undo": {
      const undoObject = typeof activity.object === "object" && activity.object ? activity.object : null;
      if (!undoObject) {
        return { success: false, status: 400, message: "Invalid Undo object" };
      }
      if (undoObject["type"] === "Follow") {
        const targetActor = typeof undoObject["object"] === "string" ? undoObject["object"] : "";
        if (!ourActorIds.has(targetActor)) {
          return { success: false, status: 400, message: "Undo Follow not directed at our actor" };
        }
        await removeFollower(env.DB, actorId);
        await storeActivity(
          env.DB,
          activity.id,
          "Undo",
          actorId,
          typeof undoObject["id"] === "string" ? undoObject["id"] : null,
          "Follow",
          null,
          activity,
        );
        return { success: true, status: 202, message: "Unfollow processed" };
      }
      return { success: true, status: 202, message: `Undo ${String(undoObject["type"] || "unknown")} ignored` };
    }

    case "Like":
    case "Announce": {
      const objectId = typeof activity.object === "string" ? activity.object : "";
      const postSlug = extractPostSlugFromAllowedUrl(objectId, env, baseUrl);
      if (!postSlug) {
        return { success: false, status: 400, message: `${activity.type} not directed at a known post` };
      }
      await storeActivity(env.DB, activity.id, activity.type, actorId, objectId, "Note", postSlug, activity);
      return { success: true, status: 202, message: `${activity.type} recorded` };
    }

    case "Create": {
      const obj = typeof activity.object === "object" && activity.object ? activity.object : null;
      const inReplyTo = obj && typeof obj["inReplyTo"] === "string" ? obj["inReplyTo"] : "";
      if (!inReplyTo) {
        return { success: true, status: 202, message: "Create activity not a reply" };
      }
      const postSlug = extractPostSlugFromAllowedUrl(inReplyTo, env, baseUrl);
      if (!postSlug) {
        return { success: false, status: 400, message: "Reply not directed at a known post" };
      }
      await storeActivity(
        env.DB,
        activity.id,
        "Create",
        actorId,
        typeof obj?.["id"] === "string" ? obj["id"] : null,
        "Note",
        postSlug,
        activity,
      );
      return { success: true, status: 202, message: "Reply recorded" };
    }

    default:
      return { success: true, status: 202, message: `Activity type ${activity.type} ignored` };
  }
}
