import type { BlogPost, WorkerEnv } from "../types.ts";
import { recordSyndicationLog } from "../db/queries.ts";
import { validateSafeExternalUrl } from "../lib/ssrf.ts";
import { formatISODate, logError, logInfo } from "../lib/utils.ts";

export interface AudioWebhookPayload {
  event: "post.published";
  title: string;
  url: string;
  slug: string;
  publishedAt: string;
}

/**
 * Asynchronously notify an optional external audio-feed webhook when a post is published.
 * Validates the configured URL against SSRF rules and never throws or leaks secrets.
 */
export async function notifyAudioFeedWebhook(
  env: WorkerEnv,
  post: BlogPost,
  baseUrl: string,
): Promise<{ status: "success" | "skipped" | "failed"; detail?: string }> {
  const rawWebhookUrl = env.AUDIO_FEED_WEBHOOK_URL?.trim();
  if (!rawWebhookUrl) {
    await recordSyndicationLog(
      env.DB,
      post.slug,
      "audio-webhook",
      "skipped",
      null,
      "AUDIO_FEED_WEBHOOK_URL not configured",
    );
    return { status: "skipped", detail: "AUDIO_FEED_WEBHOOK_URL not configured" };
  }

  const ssrfCheck = validateSafeExternalUrl(rawWebhookUrl);
  if (!ssrfCheck.ok || !ssrfCheck.url) {
    const detail = ssrfCheck.reason || "Blocked webhook URL";
    logError("audio_webhook_blocked", new Error(detail), { slug: post.slug });
    await recordSyndicationLog(env.DB, post.slug, "audio-webhook", "failed", rawWebhookUrl, detail);
    return { status: "failed", detail };
  }

  const webhookUrl = ssrfCheck.url.href;
  const payload: AudioWebhookPayload = {
    event: "post.published",
    title: post.title,
    url: `${baseUrl}/post/${encodeURIComponent(post.slug)}`,
    slug: post.slug,
    publishedAt: formatISODate(post.published_at),
  };

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": "Postherous/2.0 (Audio Feed Webhook)",
  };
  const secret = env.AUDIO_FEED_WEBHOOK_SECRET?.trim();
  if (secret) {
    headers["Authorization"] = `Bearer ${secret}`;
  }

  try {
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      redirect: "manual",
      signal: AbortSignal.timeout(8_000),
    });

    if (response.status >= 300 && response.status < 400) {
      const detail = `Blocked redirect response (HTTP ${response.status})`;
      logError("audio_webhook_redirect_blocked", new Error(detail), {
        slug: post.slug,
        targetHost: ssrfCheck.url.hostname,
      });
      await recordSyndicationLog(env.DB, post.slug, "audio-webhook", "failed", webhookUrl, detail);
      return { status: "failed", detail };
    }

    if (!response.ok) {
      const errSnippet = (await response.text().catch(() => "")).slice(0, 200);
      const detail = `HTTP ${response.status}${errSnippet ? `: ${errSnippet}` : ""}`;
      logError("audio_webhook_failed", new Error(detail), {
        slug: post.slug,
        targetHost: ssrfCheck.url.hostname,
      });
      await recordSyndicationLog(env.DB, post.slug, "audio-webhook", "failed", webhookUrl, detail);
      return { status: "failed", detail };
    }

    logInfo("audio_webhook_notified", {
      slug: post.slug,
      targetHost: ssrfCheck.url.hostname,
      status: response.status,
    });
    await recordSyndicationLog(
      env.DB,
      post.slug,
      "audio-webhook",
      "success",
      webhookUrl,
      `HTTP ${response.status}`,
    );
    return { status: "success", detail: `HTTP ${response.status}` };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    logError("audio_webhook_error", error, {
      slug: post.slug,
      targetHost: ssrfCheck.url.hostname,
    });
    await recordSyndicationLog(env.DB, post.slug, "audio-webhook", "failed", webhookUrl, detail);
    return { status: "failed", detail };
  }
}
