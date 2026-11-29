import type { BlogConfig, BlogPost } from "../types.ts";
import { sanitizeHtml } from "../lib/html-sanitizer.ts";
import {
  escapeXml,
  formatISODate,
  formatRSSDate,
  safeCdata,
  truncateHTML,
} from "../lib/utils.ts";

function getDomain(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "posthero.us";
  }
}

function absolutizeRelativeImageUrls(html: string, baseUrl: string): string {
  return html.replace(/src="(\/images\/[^"]+)"/g, `src="${baseUrl}$1"`);
}

/**
 * Generate RSS 2.0 XML feed (`/rss`).
 */
export function generateRSSFeed(
  posts: BlogPost[],
  baseUrl: string,
  config: BlogConfig,
  websubHubUrl?: string,
): string {
  const now = new Date();
  const domain = getDomain(baseUrl);
  const hubLink = websubHubUrl
    ? `\n    <atom:link href="${escapeXml(websubHubUrl)}" rel="hub"/>`
    : "";

  const itemsXml = posts
    .map((post) => {
      const link = `${baseUrl}/post/${encodeURIComponent(post.slug)}`;
      const cleanHtml = absolutizeRelativeImageUrls(sanitizeHtml(post.content), baseUrl);
      const description = truncateHTML(cleanHtml, 300);
      const authorName = post.author_name || config.author_name || domain;
      return `    <item>
      <title><![CDATA[${safeCdata(post.title)}]]></title>
      <link>${escapeXml(link)}</link>
      <guid isPermaLink="true">${escapeXml(link)}</guid>
      <description><![CDATA[${safeCdata(description)}]]></description>
      <content:encoded><![CDATA[${safeCdata(cleanHtml)}]]></content:encoded>
      <pubDate>${formatRSSDate(new Date(post.published_at))}</pubDate>
      <author>${escapeXml(`blog@${domain} (${authorName})`)}</author>
    </item>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>${escapeXml(config.blog_title)}</title>
    <link>${escapeXml(baseUrl)}</link>
    <description>${escapeXml(config.blog_description)}</description>
    <language>en-us</language>
    <lastBuildDate>${formatRSSDate(now)}</lastBuildDate>
    <generator>Postherous on Cloudflare Workers</generator>
    <atom:link href="${escapeXml(`${baseUrl}/rss`)}" rel="self" type="application/rss+xml"/>${hubLink}
    <ttl>60</ttl>
${itemsXml}
  </channel>
</rss>`;
}

/**
 * Generate Atom 1.0 XML feed (`/feed.xml`).
 */
export function generateAtomFeed(
  posts: BlogPost[],
  baseUrl: string,
  config: BlogConfig,
  websubHubUrl?: string,
): string {
  const updated = posts[0]?.updated_at || posts[0]?.published_at || new Date().toISOString();
  const hubLink = websubHubUrl ? `\n  <link href="${escapeXml(websubHubUrl)}" rel="hub"/>` : "";

  const entries = posts
    .map((post) => {
      const link = `${baseUrl}/post/${encodeURIComponent(post.slug)}`;
      const cleanHtml = absolutizeRelativeImageUrls(sanitizeHtml(post.content), baseUrl);
      const summary = truncateHTML(cleanHtml, 280);
      const author = post.author_name || config.author_name;
      return `  <entry>
    <title>${escapeXml(post.title)}</title>
    <id>${escapeXml(link)}</id>
    <link href="${escapeXml(link)}" rel="alternate" type="text/html"/>
    <published>${formatISODate(post.published_at)}</published>
    <updated>${formatISODate(post.updated_at || post.published_at)}</updated>
    <author><name>${escapeXml(author)}</name></author>
    <summary type="text">${escapeXml(summary)}</summary>
    <content type="html"><![CDATA[${safeCdata(cleanHtml)}]]></content>
  </entry>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>${escapeXml(config.blog_title)}</title>
  <subtitle>${escapeXml(config.blog_description)}</subtitle>
  <id>${escapeXml(`${baseUrl}/`)}</id>
  <link href="${escapeXml(`${baseUrl}/feed.xml`)}" rel="self" type="application/atom+xml"/>
  <link href="${escapeXml(`${baseUrl}/`)}" rel="alternate" type="text/html"/>${hubLink}
  <updated>${formatISODate(updated)}</updated>
  <author><name>${escapeXml(config.author_name)}</name></author>
  <generator>Postherous on Cloudflare Workers</generator>
${entries}
</feed>`;
}

/**
 * Generate JSON Feed 1.1 (`/feed.json`).
 */
export function generateJSONFeed(posts: BlogPost[], baseUrl: string, config: BlogConfig): Record<string, unknown> {
  return {
    version: "https://jsonfeed.org/version/1.1",
    title: config.blog_title,
    home_page_url: `${baseUrl}/`,
    feed_url: `${baseUrl}/feed.json`,
    description: config.blog_description,
    icon: `${baseUrl}/images/1752442753496-q8omo6-logo-small.png`,
    authors: [{ name: config.author_name, url: `${baseUrl}/` }],
    language: "en-US",
    items: posts.map((post) => {
      const url = `${baseUrl}/post/${encodeURIComponent(post.slug)}`;
      const cleanHtml = absolutizeRelativeImageUrls(sanitizeHtml(post.content), baseUrl);
      return {
        id: url,
        url,
        title: post.title,
        content_html: cleanHtml,
        summary: truncateHTML(cleanHtml, 280),
        date_published: formatISODate(post.published_at),
        date_modified: formatISODate(post.updated_at || post.published_at),
        authors: [{ name: post.author_name || config.author_name }],
      };
    }),
  };
}
