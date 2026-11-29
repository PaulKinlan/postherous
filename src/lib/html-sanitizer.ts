import { escapeHtml } from "./utils.ts";

/**
 * Strict allowlist HTML sanitizer & post content normalizer.
 *
 * - Removes dangerous tags + their content (<script>, <style>, <iframe>, <object>, <embed>, <form>, <svg>, etc.)
 * - Strips all on* event handlers, srcdoc, formaction, javascript:/vbscript:/data: URLs, and unsafe inline styles
 * - Preserves rich blog & email formatting (headings, lists, tables, blockquotes, links, images, code blocks)
 * - Normalizes legacy relative-domain image paths (e.g. `src="posthero.us/images/..."` -> `src="/images/..."`)
 * - Adds `loading="lazy" decoding="async"` to images and safe `rel` attributes on external target="_blank" links
 */

const DROP_CONTENT_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "form",
  "input",
  "textarea",
  "select",
  "option",
  "button",
  "base",
  "meta",
  "link",
  "title",
  "head",
  "svg",
  "math",
  "template",
  "noscript",
]);

const ALLOWED_TAGS = new Set([
  "p",
  "div",
  "span",
  "br",
  "hr",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "del",
  "ins",
  "mark",
  "small",
  "sub",
  "sup",
  "a",
  "img",
  "figure",
  "figcaption",
  "picture",
  "source",
  "ul",
  "ol",
  "li",
  "dl",
  "dt",
  "dd",
  "blockquote",
  "pre",
  "code",
  "kbd",
  "samp",
  "var",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "caption",
  "details",
  "summary",
  "time",
  "abbr",
  "cite",
  "q",
]);

const VOID_TAGS = new Set(["br", "hr", "img", "source"]);

const GLOBAL_ALLOWED_ATTRS = new Set(["class", "dir", "lang", "title", "id"]);

const TAG_ALLOWED_ATTRS: Record<string, Set<string>> = {
  a: new Set(["href", "target", "rel", "title"]),
  img: new Set(["src", "alt", "width", "height", "loading", "decoding", "title"]),
  source: new Set(["srcset", "media", "type"]),
  time: new Set(["datetime"]),
  td: new Set(["colspan", "rowspan"]),
  th: new Set(["colspan", "rowspan", "scope"]),
  ol: new Set(["start", "type", "reversed"]),
  blockquote: new Set(["cite"]),
  q: new Set(["cite"]),
  details: new Set(["open"]),
};

/**
 * Normalize and validate a URL attribute (`href` or `src`).
 * Returns null if the URL uses an unsafe scheme (javascript:, vbscript:, data:, etc.).
 */
export function sanitizeUrl(rawUrl: string, kind: "href" | "src"): string | null {
  let trimmed = rawUrl.trim();
  if (!trimmed) return null;

  // Fix legacy Postherous bug where BASE_URL lacked protocol: `posthero.us/images/...`
  if (kind === "src") {
    const legacyHostMatch = trimmed.match(/^(?:https?:\/\/)?(?:www\.)?posthero\.us(\/images\/.+)$/i);
    if (legacyHostMatch) {
      return legacyHostMatch[1];
    }
    const bareImagesMatch = trimmed.match(/^images\/([a-zA-Z0-9._-]+)$/);
    if (bareImagesMatch) {
      return `/images/${bareImagesMatch[1]}`;
    }
  }

  // Strip ASCII control characters and whitespace before scheme inspection to stop obfuscation like `java\tscript:`
  const schemeCheck = trimmed.replace(/[\u0000-\u0020]+/g, "").toLowerCase();

  // Allow relative URLs (starting with /, ./, ../, #)
  if (
    trimmed.startsWith("/") && !trimmed.startsWith("//") ||
    trimmed.startsWith("./") ||
    trimmed.startsWith("../") ||
    (kind === "href" && trimmed.startsWith("#"))
  ) {
    return trimmed;
  }

  if (schemeCheck.startsWith("https:") || schemeCheck.startsWith("http:")) {
    return trimmed;
  }

  if (kind === "href" && schemeCheck.startsWith("mailto:")) {
    return trimmed;
  }

  // Reject javascript:, vbscript:, data:, file:, etc.
  return null;
}

/**
 * Parse attributes inside a single HTML start tag.
 */
function parseTagAttributes(attrString: string): Array<{ name: string; value: string }> {
  const attrs: Array<{ name: string; value: string }> = [];
  const attrRegex = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(attrString)) !== null) {
    const name = match[1].toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    attrs.push({ name, value });
  }
  return attrs;
}

/**
 * Sanitize untrusted HTML (e.g. from incoming emails or editor submissions) using an allowlist scanner.
 */
export function sanitizeHtml(input: string): string {
  if (!input) return "";

  // Strip HTML comments first
  const withoutComments = input.replace(/<!--[\s\S]*?-->/g, "");

  let output = "";
  let pos = 0;
  const len = withoutComments.length;
  let dropDepth = 0;
  let dropTagName = "";

  while (pos < len) {
    const lt = withoutComments.indexOf("<", pos);
    if (lt === -1) {
      if (dropDepth === 0) {
        output += withoutComments.slice(pos);
      }
      break;
    }

    // Append text before this tag
    if (lt > pos && dropDepth === 0) {
      output += withoutComments.slice(pos, lt);
    }

    // Find closing '>' respecting quoted attribute values
    let gt = -1;
    let quote: string | null = null;
    for (let i = lt + 1; i < len; i++) {
      const ch = withoutComments[i];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        gt = i;
        break;
      }
    }

    if (gt === -1) {
      // Unclosed '<' — escape literally if not inside dropped tag
      if (dropDepth === 0) {
        output += escapeHtml(withoutComments.slice(lt));
      }
      break;
    }

    const rawTag = withoutComments.slice(lt + 1, gt).trim();
    pos = gt + 1;

    if (!rawTag || rawTag.startsWith("!") || rawTag.startsWith("?")) {
      continue;
    }

    const isClosing = rawTag.startsWith("/");
    const tagBody = isClosing ? rawTag.slice(1).trim() : rawTag;
    const nameMatch = tagBody.match(/^([a-zA-Z][a-zA-Z0-9:-]*)/);
    if (!nameMatch) {
      continue;
    }

    const tagName = nameMatch[1].toLowerCase();
    const rest = tagBody.slice(nameMatch[0].length);
    const isSelfClosing = !isClosing && /\/\s*$/.test(rest);
    const attrSlice = isSelfClosing ? rest.replace(/\/\s*$/, "") : rest;

    // Handle drop-content tags (like <script>...</script>)
    if (dropDepth > 0) {
      if (!isClosing && tagName === dropTagName && !isSelfClosing) {
        dropDepth++;
      } else if (isClosing && tagName === dropTagName) {
        dropDepth--;
        if (dropDepth === 0) dropTagName = "";
      }
      continue;
    }

    if (DROP_CONTENT_TAGS.has(tagName)) {
      if (!isClosing && !isSelfClosing && !VOID_TAGS.has(tagName)) {
        dropDepth = 1;
        dropTagName = tagName;
      }
      continue;
    }

    // Drop disallowed wrapper tags (like <html>, <body>, <font>) while keeping their inner text
    if (!ALLOWED_TAGS.has(tagName)) {
      continue;
    }

    if (isClosing) {
      if (!VOID_TAGS.has(tagName)) {
        output += `</${tagName}>`;
      }
      continue;
    }

    // Filter and sanitize attributes on allowed start tags
    const parsedAttrs = parseTagAttributes(attrSlice);
    const tagAllow = TAG_ALLOWED_ATTRS[tagName];
    const kept = new Map<string, string>();

    for (const { name, value } of parsedAttrs) {
      if (name.startsWith("on") || name === "style" || name === "srcdoc" || name === "formaction") {
        continue;
      }
      if (!GLOBAL_ALLOWED_ATTRS.has(name) && !(tagAllow && tagAllow.has(name))) {
        continue;
      }

      if (name === "href") {
        const clean = sanitizeUrl(value, "href");
        if (clean) kept.set("href", clean);
        continue;
      }

      if (name === "src") {
        const clean = sanitizeUrl(value, "src");
        if (clean) kept.set("src", clean);
        continue;
      }

      if (name === "target") {
        if (value === "_blank" || value === "_self") {
          kept.set("target", value);
        }
        continue;
      }

      if (name === "id") {
        // Only allow safe identifier characters
        const safeId = value.replace(/[^a-zA-Z0-9_-]/g, "");
        if (safeId) kept.set("id", safeId);
        continue;
      }

      kept.set(name, value);
    }

    if (tagName === "a" && kept.get("target") === "_blank") {
      kept.set("rel", "noopener noreferrer");
    }

    if (tagName === "img") {
      if (!kept.has("src")) {
        // Drop images with invalid/stripped src
        continue;
      }
      if (!kept.has("loading")) kept.set("loading", "lazy");
      if (!kept.has("decoding")) kept.set("decoding", "async");
      if (!kept.has("alt")) kept.set("alt", "");
    }

    const serializedAttrs = Array.from(kept.entries())
      .map(([k, v]) => ` ${k}="${escapeHtml(v)}"`)
      .join("");

    if (VOID_TAGS.has(tagName)) {
      output += `<${tagName}${serializedAttrs}>`;
    } else {
      output += `<${tagName}${serializedAttrs}>`;
    }
  }

  return output.trim();
}

/**
 * Sanitize optional user custom CSS stored in site config to prevent </style> breakout or JS execution.
 */
export function sanitizeCustomCss(css: string): string {
  if (!css) return "";
  return css
    .replace(/<\/style/gi, "")
    .replace(/@import\b[^;]*;?/gi, "")
    .replace(/expression\s*\(/gi, "")
    .replace(/javascript\s*:/gi, "")
    .replace(/behavior\s*:/gi, "")
    .trim();
}
