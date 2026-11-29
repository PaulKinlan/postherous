import type { WorkerEnv } from "../types.ts";

/**
 * Create a URL-friendly slug from a title.
 */
export function slugify(text: string): string {
  const cleaned = text
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, "")
    .replace(/[\s_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || `post-${Date.now()}`;
}

/**
 * Extract author display name fallback from an email address.
 */
export function extractAuthorName(email: string): string {
  const localPart = email.split("@")[0] || "Author";
  return localPart
    .replace(/[._-]/g, " ")
    .replace(/\b\w/g, (l) => l.toUpperCase())
    .trim();
}

/**
 * Extract bare email address from "Display Name <email@domain.com>" or plain address.
 */
export function extractEmailAddress(emailString: string): string {
  const match = emailString.match(/<([^>]+)>/);
  return (match ? match[1] : emailString).trim();
}

/**
 * Extract optional display name from "Display Name <email@domain.com>".
 */
export function extractDisplayName(emailString: string): string | null {
  const match = emailString.match(/^([^<]+)<[^>]+>$/);
  if (!match) return null;
  const cleaned = match[1].trim().replace(/^["']|["']$/g, "").trim();
  return cleaned || null;
}

/**
 * Escape HTML special characters safely.
 */
export function escapeHtml(text: string): string {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Escape XML text safely (including CDATA terminator safety).
 */
export function escapeXml(text: string): string {
  return escapeHtml(text);
}

export function safeCdata(text: string): string {
  return String(text ?? "").replaceAll("]]>", "]]]]><![CDATA[>");
}

/**
 * Detect whether content contains HTML tags.
 */
export function isHTML(content: string): boolean {
  return /<[a-z][\s\S]*>/i.test(content);
}

/**
 * Convert plain text into safe HTML paragraphs and line breaks.
 */
export function textToHTML(text: string): string {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized) return "";
  return normalized
    .split(/\n{2,}/)
    .map((para) => `<p>${escapeHtml(para).replace(/\n/g, "<br>")}</p>`)
    .join("\n");
}

/**
 * Decode common HTML entities (named & numeric).
 */
export function decodeHTMLEntities(text: string): string {
  const entities: Record<string, string> = {
    "&amp;": "&",
    "&lt;": "<",
    "&gt;": ">",
    "&quot;": '"',
    "&#39;": "'",
    "&#039;": "'",
    "&#x27;": "'",
    "&apos;": "'",
    "&nbsp;": " ",
    "&copy;": "\u00A9",
    "&reg;": "\u00AE",
    "&trade;": "\u2122",
    "&hellip;": "\u2026",
    "&mdash;": "\u2014",
    "&ndash;": "\u2013",
    "&lsquo;": "\u2018",
    "&rsquo;": "\u2019",
    "&ldquo;": "\u201C",
    "&rdquo;": "\u201D",
  };

  let decoded = text;
  for (const [entity, char] of Object.entries(entities)) {
    decoded = decoded.replaceAll(entity, char);
  }

  decoded = decoded.replace(/&#(\d+);/g, (_m, num) => {
    const code = Number.parseInt(num, 10);
    return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
      ? String.fromCodePoint(code)
      : "";
  });

  decoded = decoded.replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
    const code = Number.parseInt(hex, 16);
    return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
      ? String.fromCodePoint(code)
      : "";
  });

  return decoded;
}

/**
 * Strip HTML tags to plain text and decode entities.
 */
export function htmlToPlainText(html: string): string {
  const stripped = html
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return decodeHTMLEntities(stripped);
}

/**
 * Truncate HTML content to a clean plain-text excerpt.
 */
export function truncateHTML(html: string, maxLength = 200): string {
  const text = htmlToPlainText(html);
  if (text.length <= maxLength) return text;
  const cut = text.slice(0, maxLength);
  const lastSpace = cut.lastIndexOf(" ");
  const boundary = lastSpace > maxLength * 0.6 ? cut.slice(0, lastSpace) : cut;
  return boundary.trim() + "…";
}

/**
 * Estimate reading time in minutes (minimum 1 min).
 */
export function estimateReadingTime(content: string): { words: number; minutes: number; label: string } {
  const text = htmlToPlainText(content);
  const words = text ? text.split(/\s+/).filter(Boolean).length : 0;
  const minutes = Math.max(1, Math.ceil(words / 220));
  return {
    words,
    minutes,
    label: `${minutes} min read`,
  };
}

/**
 * Format an ISO/SQLite date string cleanly for display.
 */
export function formatDisplayDate(dateString: string, includeTime = false): string {
  const date = new Date(dateString);
  if (Number.isNaN(date.getTime())) return dateString;
  const opts: Intl.DateTimeFormatOptions = {
    year: "numeric",
    month: "long",
    day: "numeric",
  };
  if (includeTime) {
    opts.hour = "2-digit";
    opts.minute = "2-digit";
  }
  return date.toLocaleDateString("en-US", opts);
}

export function formatMonthYear(year: string, month: string): string {
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, 1));
  if (Number.isNaN(date.getTime())) return `${year}-${month}`;
  return date.toLocaleDateString("en-US", { year: "numeric", month: "long", timeZone: "UTC" });
}

export function formatRSSDate(date: Date): string {
  return date.toUTCString();
}

export function formatISODate(dateInput: string | Date): string {
  const date = typeof dateInput === "string" ? new Date(dateInput) : dateInput;
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

/**
 * Count user-perceived graphemes for AT Protocol's 300-grapheme limit.
 */
export function countGraphemes(text: string): number {
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
    return Array.from(segmenter.segment(text)).length;
  }
  return Array.from(text).length;
}

export function truncateToGraphemes(text: string, maxGraphemes: number): string {
  if (countGraphemes(text) <= maxGraphemes) return text;
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
    const segments = Array.from(segmenter.segment(text));
    if (segments.length <= maxGraphemes) return text;
    const cut = Math.max(0, maxGraphemes - 1);
    return segments.slice(0, cut).map((s) => s.segment).join("") + "…";
  }
  const chars = Array.from(text);
  return chars.slice(0, Math.max(0, maxGraphemes - 1)).join("") + "…";
}

export function createATProtoPostContent(
  title: string,
  content: string,
  postUrl: string,
  maxGraphemes = 300,
): string {
  const prefix = "📝 New blog post: ";
  const suffix = `\n\nRead more: ${postUrl}`;
  const fixedLength = countGraphemes(prefix) + countGraphemes(suffix);
  const available = maxGraphemes - fixedLength;

  if (available <= 0) {
    return truncateToGraphemes(`📝 ${title}`, maxGraphemes);
  }

  const titleWithPrefix = prefix + title;
  const titleLen = countGraphemes(titleWithPrefix);

  if (titleLen >= available) {
    const truncatedTitle = truncateToGraphemes(title, Math.max(1, available - countGraphemes(prefix)));
    return truncateToGraphemes(prefix + truncatedTitle + suffix, maxGraphemes);
  }

  const spaceForContent = available - titleLen - 2;
  if (spaceForContent > 15) {
    const preview = truncateHTML(content, spaceForContent);
    return truncateToGraphemes(`${titleWithPrefix}\n\n${preview}${suffix}`, maxGraphemes);
  }
  return truncateToGraphemes(`${titleWithPrefix}${suffix}`, maxGraphemes);
}

/**
 * Normalize a BASE_URL value so it always includes https:// and has no trailing slash.
 */
export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    return trimmed;
  }
  return `https://${trimmed}`;
}

/**
 * Determine canonical public base URL (preferring env.BASE_URL, then env.ACTIVITYPUB_DOMAIN, then request origin).
 */
export function resolveCanonicalBaseUrl(env: WorkerEnv, request?: Request): string {
  if (env.BASE_URL) {
    const normalized = normalizeBaseUrl(env.BASE_URL);
    if (normalized) return normalized;
  }
  if (env.ACTIVITYPUB_DOMAIN) {
    return normalizeBaseUrl(env.ACTIVITYPUB_DOMAIN);
  }
  if (request) {
    const url = new URL(request.url);
    return `${url.protocol}//${url.host}`;
  }
  return "https://posthero.us";
}

/**
 * Determine the request's actual origin (useful for same-origin links on staging workers.dev).
 */
export function resolveRequestOrigin(request: Request, env: WorkerEnv): string {
  try {
    const url = new URL(request.url);
    return `${url.protocol}//${url.host}`;
  } catch {
    return resolveCanonicalBaseUrl(env);
  }
}

/**
 * Determine canonical ActivityPub domain.
 */
export function resolveActivityPubDomain(env: WorkerEnv, request?: Request): string {
  if (env.ACTIVITYPUB_DOMAIN) {
    return env.ACTIVITYPUB_DOMAIN.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  }
  const baseUrl = resolveCanonicalBaseUrl(env, request);
  try {
    return new URL(baseUrl).hostname;
  } catch {
    return "posthero.us";
  }
}

/**
 * Generate a cryptographically secure random hex string.
 */
export function generateSecureHex(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Structured JSON logger matching Cloudflare Workers observability best practices.
 */
export function logInfo(event: string, data: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ level: "info", event, ...data }));
}

export function logError(event: string, error: unknown, data: Record<string, unknown> = {}): void {
  const message = error instanceof Error ? error.message : String(error);
  console.error(JSON.stringify({ level: "error", event, error: message, ...data }));
}
