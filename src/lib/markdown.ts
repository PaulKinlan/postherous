import type { BlogConfig, BlogPost } from "../types.ts";
import { sanitizeHtml } from "./html-sanitizer.ts";
import { decodeHTMLEntities, formatISODate, htmlToPlainText, isHTML, truncateHTML } from "./utils.ts";

function absolutizeUrl(rawUrl: string, baseUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return `${baseUrl}${trimmed}`;
  }
  return trimmed;
}

function getAttr(attrString: string, name: string): string {
  const regex = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>` + "`" + `]+))`, "i");
  const match = attrString.match(regex);
  return decodeHTMLEntities(match?.[1] ?? match?.[2] ?? match?.[3] ?? "");
}

function stripTagsInline(html: string): string {
  return decodeHTMLEntities(html.replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();
}

/**
 * Convert sanitized blog HTML into clean Markdown.
 */
export function htmlToMarkdown(rawHtml: string, baseUrl: string): string {
  const clean = sanitizeHtml(rawHtml);
  if (!clean) return "";

  const codeBlocks: string[] = [];
  let working = clean.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_m, inner: string) => {
    const codeMatch = inner.match(/^<code\b([^>]*)>([\s\S]*?)<\/code>$/i);
    const codeText = decodeHTMLEntities(
      (codeMatch ? codeMatch[2] : inner)
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<[^>]*>/g, ""),
    ).replace(/^\n+|\n+$/g, "");
    const idx = codeBlocks.length;
    codeBlocks.push(`\n\n\`\`\`\n${codeText}\n\`\`\`\n\n`);
    return `\u0000CODEBLOCK_${idx}\u0000`;
  });

  // Inline code (protect before emphasis/link replacements)
  const inlineCodes: string[] = [];
  working = working.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_m, inner: string) => {
    const text = decodeHTMLEntities(inner.replace(/<[^>]*>/g, "")).trim();
    const fence = text.includes("`") ? "``" : "`";
    const idx = inlineCodes.length;
    inlineCodes.push(`${fence}${text}${fence}`);
    return `\u0000INLINECODE_${idx}\u0000`;
  });

  // Images
  working = working.replace(/<img\b([^>]*)>/gi, (_m, attrs: string) => {
    const src = absolutizeUrl(getAttr(attrs, "src"), baseUrl);
    if (!src) return "";
    const alt = getAttr(attrs, "alt").replace(/[\[\]\r\n]/g, " ").trim();
    return `![${alt}](${src})`;
  });

  // Links
  working = working.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_m, attrs: string, inner: string) => {
    const href = absolutizeUrl(getAttr(attrs, "href"), baseUrl);
    const label = stripTagsInline(inner) || href;
    if (!href) return label;
    return `[${label}](${href})`;
  });

  // Headings
  working = working.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, level: string, inner: string) => {
    const hashes = "#".repeat(Number(level));
    const text = stripTagsInline(inner);
    return text ? `\n\n${hashes} ${text}\n\n` : "";
  });

  // Blockquotes
  working = working.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_m, inner: string) => {
    const text = htmlToPlainText(inner);
    if (!text) return "";
    const quoted = text
      .split(/\n+/)
      .map((line) => `> ${line.trim()}`)
      .join("\n");
    return `\n\n${quoted}\n\n`;
  });

  // Ordered & unordered lists
  working = working.replace(/<ol\b[^>]*>([\s\S]*?)<\/ol>/gi, (_m, inner: string) => {
    let idx = 1;
    const items = inner.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_lm, liInner: string) => {
      const text = liInner
        .replace(/<\/?(?:p|div)\b[^>]*>/gi, " ")
        .replace(/<[^>]*>/g, "")
        .replace(/\s+/g, " ")
        .trim();
      const line = text ? `${idx}. ${decodeHTMLEntities(text)}\n` : "";
      idx++;
      return line;
    });
    return `\n\n${items.replace(/<[^>]*>/g, "").trim()}\n\n`;
  });

  working = working.replace(/<ul\b[^>]*>([\s\S]*?)<\/ul>/gi, (_m, inner: string) => {
    const items = inner.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_lm, liInner: string) => {
      const text = liInner
        .replace(/<\/?(?:p|div)\b[^>]*>/gi, " ")
        .replace(/<[^>]*>/g, "")
        .replace(/\s+/g, " ")
        .trim();
      return text ? `- ${decodeHTMLEntities(text)}\n` : "";
    });
    return `\n\n${items.replace(/<[^>]*>/g, "").trim()}\n\n`;
  });

  // Inline formatting
  working = working
    .replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, (_m, inner: string) => {
      const t = inner.trim();
      return t ? `**${t}**` : "";
    })
    .replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, (_m, inner: string) => {
      const t = inner.trim();
      return t ? `*${t}*` : "";
    })
    .replace(/<(?:del|s)\b[^>]*>([\s\S]*?)<\/(?:del|s)>/gi, (_m, inner: string) => {
      const t = inner.trim();
      return t ? `~~${t}~~` : "";
    });

  // Structural breaks
  working = working
    .replace(/<hr\b[^>]*\/?>/gi, "\n\n---\n\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|figure|figcaption|section|article|tr|table)>/gi, "\n\n")
    .replace(/<(?:p|div|figure|figcaption|section|article|tr|table)\b[^>]*>/gi, "")
    .replace(/<t[hd]\b[^>]*>/gi, " ")
    .replace(/<\/t[hd]>/gi, " | ");

  // Strip remaining HTML tags
  working = working.replace(/<[^>]*>/g, "");
  working = decodeHTMLEntities(working);

  // Restore inline code and code blocks
  working = working.replace(/\u0000INLINECODE_(\d+)\u0000/g, (_m, idx: string) => inlineCodes[Number(idx)] ?? "");
  working = working.replace(/\u0000CODEBLOCK_(\d+)\u0000/g, (_m, idx: string) => codeBlocks[Number(idx)] ?? "");

  return working
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Render a blog post as Markdown with YAML frontmatter.
 */
export function renderPostMarkdown(post: BlogPost, baseUrl: string, config: BlogConfig): string {
  const canonicalUrl = `${baseUrl}/post/${encodeURIComponent(post.slug)}`;
  const publishedIso = formatISODate(post.published_at);
  const author = post.author_name || config.author_name || post.author_email;

  const body =
    post.content_type === "html" || isHTML(post.content)
      ? htmlToMarkdown(post.content, baseUrl)
      : post.content.trim();

  const frontmatter = [
    "---",
    `title: ${JSON.stringify(post.title)}`,
    `date: ${JSON.stringify(publishedIso)}`,
    `url: ${JSON.stringify(canonicalUrl)}`,
    `author: ${JSON.stringify(author)}`,
    "---",
  ].join("\n");

  return `${frontmatter}\n\n# ${post.title}\n\n${body}\n`;
}

/**
 * Render the `/llms.txt` Markdown directory for AI agents and crawlers.
 */
export function renderLlmsTxt(posts: BlogPost[], baseUrl: string, config: BlogConfig): string {
  const lines: string[] = [
    `# ${config.blog_title}`,
    "",
    `> ${config.blog_description}`,
    "",
    "## Feeds & Endpoints",
    "",
    `- [RSS 2.0 Feed](${baseUrl}/rss)`,
    `- [Atom 1.0 Feed](${baseUrl}/feed.xml)`,
    `- [JSON Feed 1.1](${baseUrl}/feed.json)`,
    `- [Webmention Endpoint](${baseUrl}/webmention)`,
    "",
    "## Recent Posts",
    "",
  ];

  if (posts.length === 0) {
    lines.push("- No published posts yet.");
  } else {
    for (const post of posts) {
      const mdUrl = `${baseUrl}/post/${encodeURIComponent(post.slug)}.md`;
      const datePrefix = formatISODate(post.published_at).slice(0, 10);
      const summary = truncateHTML(post.content, 140);
      lines.push(`- [${post.title}](${mdUrl}) (${datePrefix})${summary ? `: ${summary}` : ""}`);
    }
  }

  lines.push("");
  return lines.join("\n");
}

function getAcceptQuality(acceptHeader: string, targetMime: string): number {
  const parts = acceptHeader.toLowerCase().split(",");
  let best = -1;
  for (const part of parts) {
    const segments = part.trim().split(";").map((s) => s.trim());
    const mime = segments[0];
    if (mime !== targetMime) continue;
    let q = 1;
    for (const param of segments.slice(1)) {
      if (param.startsWith("q=")) {
        const parsed = Number.parseFloat(param.slice(2));
        if (Number.isFinite(parsed)) q = parsed;
      }
    }
    if (q > best) best = q;
  }
  return best;
}

/**
 * Return true if the client's Accept header explicitly prefers `text/markdown` over `text/html`.
 */
export function prefersMarkdown(acceptHeader: string): boolean {
  if (!acceptHeader) return false;
  const mdQ = getAcceptQuality(acceptHeader, "text/markdown");
  if (mdQ <= 0) return false;
  const htmlQ = getAcceptQuality(acceptHeader, "text/html");
  if (htmlQ < 0) return true;
  if (mdQ !== htmlQ) return mdQ > htmlQ;
  const lower = acceptHeader.toLowerCase();
  return lower.indexOf("text/markdown") < lower.indexOf("text/html");
}
