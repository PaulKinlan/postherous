import type { BlogPost, WorkerEnv } from "../types.ts";
import { recordSyndicationLog } from "../db/queries.ts";
import {
  createATProtoPostContent,
  logError,
  logInfo,
  truncateHTML,
} from "../lib/utils.ts";

interface ATProtoSession {
  did: string;
  accessJwt: string;
}

function buildUrlFacet(text: string, postUrl: string): Array<Record<string, unknown>> {
  const index = text.indexOf(postUrl);
  if (index === -1) return [];
  const encoder = new TextEncoder();
  const byteStart = encoder.encode(text.slice(0, index)).byteLength;
  const byteEnd = byteStart + encoder.encode(postUrl).byteLength;
  return [
    {
      index: { byteStart, byteEnd },
      features: [
        {
          $type: "app.bsky.richtext.facet#link",
          uri: postUrl,
        },
      ],
    },
  ];
}

async function createATProtoSession(handle: string, password: string): Promise<ATProtoSession> {
  const response = await fetch("https://bsky.social/xrpc/com.atproto.server.createSession", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: handle, password }),
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) {
    const error = await response.text().catch(() => "");
    throw new Error(`ATProto auth failed (${response.status}): ${error.slice(0, 200)}`);
  }

  return (await response.json()) as ATProtoSession;
}

/**
 * Syndicate a published blog post to Bluesky (AT Protocol).
 */
export async function publishToATProtocol(
  env: WorkerEnv,
  post: BlogPost,
  baseUrl: string,
): Promise<{ status: "success" | "skipped" | "failed"; uri?: string; detail?: string }> {
  const handle = env.ATPROTO_HANDLE;
  const password = env.ATPROTO_PASSWORD;

  if (!handle || !password) {
    await recordSyndicationLog(env.DB, post.slug, "bluesky", "skipped", null, "ATProto credentials not configured");
    return { status: "skipped", detail: "ATProto credentials not configured" };
  }

  try {
    const session = await createATProtoSession(handle, password);
    const postUrl = `${baseUrl}/post/${encodeURIComponent(post.slug)}`;
    const text = createATProtoPostContent(post.title, post.content, postUrl, 300);
    const facets = buildUrlFacet(text, postUrl);

    const record: Record<string, unknown> = {
      $type: "app.bsky.feed.post",
      text,
      createdAt: new Date().toISOString(),
      embed: {
        $type: "app.bsky.embed.external",
        external: {
          uri: postUrl,
          title: post.title,
          description: truncateHTML(post.content, 300),
        },
      },
    };
    if (facets.length > 0) {
      record.facets = facets;
    }

    const response = await fetch("https://bsky.social/xrpc/com.atproto.repo.createRecord", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${session.accessJwt}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        repo: session.did,
        collection: "app.bsky.feed.post",
        record,
      }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      const error = await response.text().catch(() => "");
      const detail = `HTTP ${response.status}: ${error.slice(0, 300)}`;
      logError("atproto_publish_failed", new Error(detail), { slug: post.slug });
      await recordSyndicationLog(env.DB, post.slug, "bluesky", "failed", handle, detail);
      return { status: "failed", detail };
    }

    const result = (await response.json()) as { uri?: string };
    logInfo("atproto_published", { slug: post.slug, uri: result.uri });
    await recordSyndicationLog(env.DB, post.slug, "bluesky", "success", handle, result.uri ?? "Published");
    return { status: "success", uri: result.uri };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    logError("atproto_publish_error", error, { slug: post.slug });
    await recordSyndicationLog(env.DB, post.slug, "bluesky", "failed", handle, detail);
    return { status: "failed", detail };
  }
}
