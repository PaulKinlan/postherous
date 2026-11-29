import type { Webmention, WorkerEnv } from "../types.ts";
import { getPostBySlug, upsertWebmention } from "../db/queries.ts";
import { safeFetchText, validateSafeExternalUrl } from "../lib/ssrf.ts";
import {
  decodeHTMLEntities,
  htmlToPlainText,
  logError,
  logInfo,
  resolveActivityPubDomain,
  resolveCanonicalBaseUrl,
  resolveRequestOrigin,
} from "../lib/utils.ts";

export interface WebmentionProcessResult {
  ok: boolean;
  status: number;
  message: string;
  webmention?: Webmention;
}

function normalizeUrlForComparison(u: URL): string {
  const path = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, "") : u.pathname;
  return `${u.origin}${path}${u.search}`;
}

function cleanPlainText(raw: string, maxLength: number): string | null {
  const text = htmlToPlainText(raw)
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .trim();
  if (!text) return null;
  if (text.length <= maxLength) return text;
  const cut = text.slice(0, maxLength);
  const lastSpace = cut.lastIndexOf(" ");
  const boundary = lastSpace > maxLength * 0.6 ? cut.slice(0, lastSpace) : cut;
  return `${boundary.trim()}…`;
}

function extractMetaContent(html: string, names: string[]): string | null {
  const metaRegex = /<meta\b([^>]+)>/gi;
  let match: RegExpExecArray | null;
  while ((match = metaRegex.exec(html)) !== null) {
    const attrs = match[1];
    const nameMatch = attrs.match(/\b(?:name|property)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i);
    const key = (nameMatch?.[1] ?? nameMatch?.[2] ?? nameMatch?.[3] ?? "").toLowerCase();
    if (!names.includes(key)) continue;
    const contentMatch = attrs.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i);
    const value = contentMatch?.[1] ?? contentMatch?.[2] ?? contentMatch?.[3] ?? "";
    if (value.trim()) return decodeHTMLEntities(value);
  }
  return null;
}

function extractTagWithClass(html: string, className: string): string | null {
  const regex = new RegExp(
    `<([a-z][a-z0-9]*)\\b[^>]*\\bclass\\s*=\\s*(?:"[^"]*\\b${className}\\b[^"]*"|'[^']*\\b${className}\\b[^']*')[^>]*>([\\s\\S]{1,4000}?)<\\/\\1>`,
    "i",
  );
  const match = html.match(regex);
  return match ? match[2] : null;
}

/**
 * Check whether an HTML or plain-text document actually contains a link to `targetUrl`.
 */
export function documentLinksToTarget(
  body: string,
  contentType: string,
  sourceFinalUrl: string,
  targetUrl: URL,
): boolean {
  const targetNorm = normalizeUrlForComparison(targetUrl);
  const lowerCt = contentType.toLowerCase();

  if (lowerCt.includes("text/plain")) {
    const matches = body.match(/https?:\/\/[^\s<>"')]+/gi) || [];
    for (const candidate of matches) {
      try {
        const parsed = new URL(candidate);
        if (parsed.href === targetUrl.href || normalizeUrlForComparison(parsed) === targetNorm) {
          return true;
        }
      } catch {
        // ignore invalid URL token
      }
    }
    return false;
  }

  // Strip HTML comments before scanning attributes
  const withoutComments = body.replace(/<!--[\s\S]*?-->/g, "");
  const attrRegex = /\b(?:href|src|cite|data)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(withoutComments)) !== null) {
    const rawAttr = decodeHTMLEntities((match[1] ?? match[2] ?? match[3] ?? "").trim());
    if (!rawAttr) continue;
    try {
      const resolved = new URL(rawAttr, sourceFinalUrl);
      if (resolved.protocol !== "http:" && resolved.protocol !== "https:") continue;
      if (resolved.href === targetUrl.href) return true;
      if (!targetUrl.hash && normalizeUrlForComparison(resolved) === targetNorm) {
        return true;
      }
    } catch {
      // ignore malformed URL attributes
    }
  }

  return false;
}

/**
 * Extract sanitized plain-text author name and excerpt from a verified source document.
 */
export function extractWebmentionMetadata(
  body: string,
  contentType: string,
  targetUrl: URL,
): { authorName: string | null; excerpt: string | null } {
  if (contentType.toLowerCase().includes("text/plain")) {
    return {
      authorName: null,
      excerpt: cleanPlainText(body, 280),
    };
  }

  // Author extraction: microformats2 p-author / h-card -> rel="author" -> <meta name="author">
  let rawAuthor: string | null = null;
  const pAuthorBlock = extractTagWithClass(body, "p-author");
  if (pAuthorBlock) {
    const pName = extractTagWithClass(pAuthorBlock, "p-name");
    rawAuthor = pName ?? pAuthorBlock;
  }
  if (!rawAuthor) {
    const relAuthorMatch = body.match(/<a\b[^>]*\brel\s*=\s*(?:"[^"]*\bauthor\b[^"]*"|'[^']*\bauthor\b[^']*')[^>]*>([\s\S]{1,300}?)<\/a>/i);
    if (relAuthorMatch) rawAuthor = relAuthorMatch[1];
  }
  if (!rawAuthor) {
    rawAuthor = extractMetaContent(body, ["author", "article:author"]);
  }
  const authorName = rawAuthor ? cleanPlainText(rawAuthor, 120) : null;

  // Excerpt extraction: microformats2 e-content / p-summary -> meta description -> <title> -> body text
  let rawExcerpt =
    extractTagWithClass(body, "e-content") ??
    extractTagWithClass(body, "p-summary") ??
    extractMetaContent(body, ["og:description", "description"]);

  if (!rawExcerpt) {
    const titleMatch = body.match(/<title\b[^>]*>([\s\S]{1,300}?)<\/title>/i);
    if (titleMatch) rawExcerpt = titleMatch[1];
  }
  if (!rawExcerpt) {
    const bodyMatch = body.match(/<body\b[^>]*>([\s\S]*)<\/body>/i);
    rawExcerpt = bodyMatch ? bodyMatch[1] : body;
  }

  // Avoid leaking bare target URL as the only excerpt if better text exists
  let excerpt = rawExcerpt ? cleanPlainText(rawExcerpt, 280) : null;
  if (!excerpt && body.includes(targetUrl.href)) {
    excerpt = cleanPlainText(body, 280);
  }

  return { authorName, excerpt };
}

/**
 * Validate, verify (W3C Webmention spec + strict SSRF protection), and persist a Webmention.
 */
export async function processWebmention(
  env: WorkerEnv,
  request: Request,
  rawSource: string,
  rawTarget: string,
): Promise<WebmentionProcessResult> {
  const sourceStr = rawSource.trim();
  const targetStr = rawTarget.trim();

  if (!sourceStr || !targetStr) {
    return { ok: false, status: 400, message: "Both source and target parameters are required" };
  }

  // 1. Validate source against strict SSRF policy
  const sourceCheck = validateSafeExternalUrl(sourceStr);
  if (!sourceCheck.ok || !sourceCheck.url) {
    return {
      ok: false,
      status: 400,
      message: sourceCheck.reason ? `Invalid source URL: ${sourceCheck.reason}` : "Invalid source URL",
    };
  }
  const sourceUrl = sourceCheck.url;

  // 2. Validate target URL structure, host ownership, and post existence
  let targetUrl: URL;
  try {
    targetUrl = new URL(targetStr);
  } catch {
    return { ok: false, status: 400, message: "Invalid target URL" };
  }
  if (targetUrl.protocol !== "http:" && targetUrl.protocol !== "https:") {
    return { ok: false, status: 400, message: "Target URL must use http: or https:" };
  }
  if (targetUrl.username !== "" || targetUrl.password !== "") {
    return { ok: false, status: 400, message: "Invalid target URL" };
  }

  if (
    sourceUrl.href === targetUrl.href ||
    normalizeUrlForComparison(sourceUrl) === normalizeUrlForComparison(targetUrl)
  ) {
    return { ok: false, status: 400, message: "Source and target URLs must be different" };
  }

  const canonicalBase = resolveCanonicalBaseUrl(env, request);
  const requestOrigin = resolveRequestOrigin(request, env);
  const allowedHosts = new Set([
    new URL(canonicalBase).hostname.toLowerCase(),
    new URL(requestOrigin).hostname.toLowerCase(),
    resolveActivityPubDomain(env, request).toLowerCase(),
  ]);

  if (!allowedHosts.has(targetUrl.hostname.toLowerCase())) {
    return { ok: false, status: 400, message: "Target URL does not belong to this site" };
  }

  const slugMatch = targetUrl.pathname.match(/^\/post\/([^/]+)\/?$/);
  if (!slugMatch) {
    return { ok: false, status: 400, message: "Target URL does not match a published post" };
  }

  let postSlug: string;
  try {
    postSlug = decodeURIComponent(slugMatch[1]);
  } catch {
    return { ok: false, status: 400, message: "Invalid target post slug" };
  }
  if (!postSlug || postSlug.endsWith(".md")) {
    return { ok: false, status: 400, message: "Target URL must point to a published post" };
  }

  const post = await getPostBySlug(env.DB, postSlug);
  if (!post) {
    return { ok: false, status: 400, message: "Target post not found" };
  }

  // 3. SSRF-safe fetch of source document (blocks private redirects, enforces byte cap & timeout)
  let fetched: Awaited<ReturnType<typeof safeFetchText>>;
  try {
    fetched = await safeFetchText(sourceUrl.href, {
      timeoutMs: 8_000,
      maxBytes: 512 * 1024,
      maxRedirects: 5,
      headers: {
        Accept: "text/html, application/xhtml+xml, text/plain;q=0.8",
        "User-Agent": "Postherous/2.0 (Webmention Receiver)",
      },
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : "Failed to fetch source URL";
    logError("webmention_fetch_failed", err, { source: sourceUrl.href, postSlug });
    return { ok: false, status: 400, message: `Unable to fetch source URL: ${reason}` };
  }

  if (fetched.status < 200 || fetched.status >= 300) {
    return { ok: false, status: 400, message: `Source URL returned HTTP ${fetched.status}` };
  }

  const ctLower = fetched.contentType.toLowerCase();
  if (
    ctLower &&
    !ctLower.includes("text/html") &&
    !ctLower.includes("application/xhtml+xml") &&
    !ctLower.includes("text/plain")
  ) {
    return { ok: false, status: 400, message: "Source URL must return HTML or plain text" };
  }

  // 4. Verify source document actually links to target
  if (!documentLinksToTarget(fetched.body, fetched.contentType, fetched.finalUrl, targetUrl)) {
    return { ok: false, status: 400, message: "Source document does not contain a link to target URL" };
  }

  // 5. Extract sanitized plain-text metadata and persist as pending
  const { authorName, excerpt } = extractWebmentionMetadata(
    fetched.body,
    fetched.contentType,
    targetUrl,
  );

  const canonicalTargetUrl = `${canonicalBase}/post/${encodeURIComponent(post.slug)}`;
  const webmention = await upsertWebmention(env.DB, {
    source_url: sourceUrl.href,
    target_url: canonicalTargetUrl,
    post_slug: post.slug,
    author_name: authorName,
    excerpt,
    verified_at: new Date().toISOString(),
  });

  logInfo("webmention_accepted", {
    id: webmention.id,
    postSlug: post.slug,
    sourceUrl: sourceUrl.href,
  });

  return {
    ok: true,
    status: 202,
    message: "Webmention received and queued for moderation",
    webmention,
  };
}
