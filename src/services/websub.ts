import type { WorkerEnv } from "../types.ts";
import {
  addWebSubSubscription,
  getActiveWebSubSubscriptions,
  recordSyndicationLog,
  removeWebSubSubscription,
} from "../db/queries.ts";
import { logError, logInfo, resolveCanonicalBaseUrl } from "../lib/utils.ts";

/**
 * Handle WebSub hub subscription verification requests (`GET /websub`).
 */
export async function handleWebSubSubscription(
  env: WorkerEnv,
  params: {
    mode: string;
    callback: string;
    topic: string;
    challenge?: string;
    leaseSeconds?: number;
    secret?: string;
  },
  baseUrl: string,
): Promise<{ status: number; body: string }> {
  const canonicalBase = resolveCanonicalBaseUrl(env);
  const validTopics = new Set([
    `${baseUrl}/rss`,
    `${baseUrl}/feed.xml`,
    `${canonicalBase}/rss`,
    `${canonicalBase}/feed.xml`,
  ]);

  if (!validTopics.has(params.topic)) {
    return { status: 400, body: `Invalid topic URL: ${params.topic}` };
  }

  try {
    new URL(params.callback);
  } catch {
    return { status: 400, body: "Invalid callback URL" };
  }

  if (params.mode === "subscribe") {
    await addWebSubSubscription(
      env.DB,
      params.callback,
      params.topic,
      params.leaseSeconds,
      params.secret,
    );
    return { status: 200, body: params.challenge || "OK" };
  }

  if (params.mode === "unsubscribe") {
    await removeWebSubSubscription(env.DB, params.callback);
    return { status: 200, body: params.challenge || "OK" };
  }

  return { status: 400, body: `Unsupported hub.mode: ${params.mode}` };
}

/**
 * Notify configured WebSub hub and active subscribers after publishing a post.
 */
export async function notifyWebSubSubscribers(
  env: WorkerEnv,
  postSlug: string,
  baseUrl: string,
): Promise<void> {
  const hubUrl = env.WEBSUB_HUB_URL;
  const topicUrl = `${baseUrl}/rss`;

  if (hubUrl) {
    try {
      const formData = new FormData();
      formData.append("hub.mode", "publish");
      formData.append("hub.url", topicUrl);

      const response = await fetch(hubUrl, {
        method: "POST",
        body: formData,
        signal: AbortSignal.timeout(8_000),
      });

      if (response.ok) {
        logInfo("websub_hub_notified", { hubUrl, topicUrl, postSlug });
        await recordSyndicationLog(env.DB, postSlug, "websub", "success", hubUrl, "Hub notified");
      } else {
        const msg = `HTTP ${response.status}: ${(await response.text().catch(() => "")).slice(0, 200)}`;
        logError("websub_hub_failed", new Error(msg), { hubUrl, postSlug });
        await recordSyndicationLog(env.DB, postSlug, "websub", "failed", hubUrl, msg);
      }
      return;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logError("websub_hub_error", error, { hubUrl, postSlug });
      await recordSyndicationLog(env.DB, postSlug, "websub", "failed", hubUrl, msg);
      return;
    }
  }

  const subs = await getActiveWebSubSubscriptions(env.DB);
  if (subs.length === 0) {
    await recordSyndicationLog(env.DB, postSlug, "websub", "skipped", null, "No WEBSUB_HUB_URL or active subscribers");
    return;
  }

  await Promise.allSettled(
    subs.map(async (sub) => {
      try {
        const res = await fetch(sub.callback_url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ topic: sub.topic_url, postSlug }),
          signal: AbortSignal.timeout(8_000),
        });
        await recordSyndicationLog(
          env.DB,
          postSlug,
          "websub",
          res.ok ? "success" : "failed",
          sub.callback_url,
          `HTTP ${res.status}`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await recordSyndicationLog(env.DB, postSlug, "websub", "failed", sub.callback_url, msg);
      }
    }),
  );
}
