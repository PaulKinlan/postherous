import type {
  ActivityPubActivityRow,
  ActivityPubFollower,
  ArchiveBucket,
  BlogConfig,
  BlogPost,
  Webmention,
} from "../types.ts";
import { sanitizeHtml } from "../lib/html-sanitizer.ts";
import {
  escapeHtml,
  estimateReadingTime,
  formatDisplayDate,
  formatMonthYear,
  isHTML,
  textToHTML,
  truncateHTML,
} from "../lib/utils.ts";
import { renderPageShell } from "./layout.ts";

function renderPostContentHtml(post: BlogPost): string {
  if (post.content_type === "html" || isHTML(post.content)) {
    return sanitizeHtml(post.content);
  }
  return sanitizeHtml(textToHTML(post.content));
}

function extractFirstImageUrl(html: string, baseUrl: string): string | undefined {
  const match = html.match(/<img[^>]+src="([^"]+)"/i);
  if (!match) return undefined;
  const src = match[1];
  if (src.startsWith("/")) return `${baseUrl}${src}`;
  if (src.startsWith("http://") || src.startsWith("https://")) return src;
  return undefined;
}

export function renderBlogHomePage(opts: {
  posts: BlogPost[];
  totalPosts: number;
  page: number;
  perPage: number;
  archiveBuckets: ArchiveBucket[];
  baseUrl: string;
  config: BlogConfig;
}): string {
  const { posts, totalPosts, page, perPage, archiveBuckets, baseUrl, config } = opts;
  const totalPages = Math.max(1, Math.ceil(totalPosts / perPage));

  const postCards =
    posts.length === 0
      ? `<div class="card" style="text-align:center">
          <h2>No posts yet</h2>
          <p class="post-excerpt">Send an email to your configured address to publish your first post.</p>
        </div>`
      : `<ul class="post-list">
          ${posts
            .map((post) => {
              const reading = estimateReadingTime(post.content);
              const excerpt = truncateHTML(post.content, 240);
              const postHref = `/post/${encodeURIComponent(post.slug)}`;
              return `<li>
                <article class="card">
                  <h2 class="post-card-title">
                    <a href="${postHref}">${escapeHtml(post.title)}</a>
                  </h2>
                  <div class="post-meta">
                    <span>By ${escapeHtml(post.author_name || post.author_email)}</span>
                    <time datetime="${escapeHtml(post.published_at)}">${escapeHtml(formatDisplayDate(post.published_at))}</time>
                    <span>${escapeHtml(reading.label)}</span>
                  </div>
                  <p class="post-excerpt">${escapeHtml(excerpt)}</p>
                  <div class="post-card-footer">
                    <a href="${postHref}">Read article →</a>
                  </div>
                </article>
              </li>`;
            })
            .join("\n")}
        </ul>`;

  const paginationHtml =
    totalPages > 1
      ? `<nav class="pagination" aria-label="Pagination">
          ${page > 1 ? `<a class="btn" href="/?page=${page - 1}">← Newer posts</a>` : `<span></span>`}
          <span class="field-hint">Page ${page} of ${totalPages}</span>
          ${page < totalPages ? `<a class="btn" href="/?page=${page + 1}">Older posts →</a>` : `<span></span>`}
        </nav>`
      : "";

  const archiveHtml =
    archiveBuckets.length > 0
      ? `<section style="margin-top:2.5rem" aria-labelledby="archive-heading">
          <h2 id="archive-heading" style="font-size:1.15rem;margin-bottom:0.75rem">Archives</h2>
          <div class="inline-actions">
            ${archiveBuckets
              .slice(0, 12)
              .map(
                (b) =>
                  `<a class="badge" style="text-decoration:none" href="/archive/${encodeURIComponent(b.year)}/${encodeURIComponent(b.month)}">${escapeHtml(formatMonthYear(b.year, b.month))} (${b.count})</a>`,
              )
              .join("\n")}
          </div>
        </section>`
      : "";

  const bodyHtml = `<div class="reading-column">
    <div class="intro-bar">
      <div>
        <p style="margin:0;color:var(--text-secondary)">${escapeHtml(config.blog_description)}</p>
      </div>
      <form class="search-form" action="/search" method="get" role="search">
        <label for="home-search" class="visually-hidden">Search posts</label>
        <input id="home-search" class="input" type="search" name="q" placeholder="Search posts…">
        <button type="submit" class="btn">Search</button>
      </form>
    </div>
    ${postCards}
    ${paginationHtml}
    ${archiveHtml}
  </div>`;

  return renderPageShell({
    title: config.blog_title,
    description: config.blog_description,
    canonicalUrl: page > 1 ? `${baseUrl}/?page=${page}` : `${baseUrl}/`,
    baseUrl,
    config,
    currentNav: "home",
    isHome: true,
    bodyHtml,
  });
}

function safeHttpHref(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
  } catch {
    // ignore invalid URL
  }
  return null;
}

function getSourceHostLabel(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname;
  } catch {
    return rawUrl;
  }
}

export function renderPostPage(opts: {
  post: BlogPost;
  baseUrl: string;
  config: BlogConfig;
  activityCounts: { likes: number; shares: number; replies: number };
  replies: ActivityPubActivityRow[];
  webmentions?: Webmention[];
  adjacent: { newer: Pick<BlogPost, "slug" | "title"> | null; older: Pick<BlogPost, "slug" | "title"> | null };
}): string {
  const { post, baseUrl, config, activityCounts, replies, webmentions = [], adjacent } = opts;
  const canonicalUrl = `${baseUrl}/post/${encodeURIComponent(post.slug)}`;
  const markdownUrl = `${canonicalUrl}.md`;
  const bodyContent = renderPostContentHtml(post);
  const reading = estimateReadingTime(post.content);
  const description = truncateHTML(bodyContent, 160);
  const ogImage = extractFirstImageUrl(bodyContent, baseUrl);

  const replyItemsHtml = replies
    .map((row) => {
      let replyHtml = "";
      try {
        const parsed = row.activity_data ? JSON.parse(row.activity_data) : null;
        const obj = parsed?.object;
        if (typeof obj?.content === "string") {
          replyHtml = sanitizeHtml(obj.content);
        }
      } catch {
        // ignore malformed JSON
      }
      return `<li class="card">
        <div class="post-meta">
          <a href="${escapeHtml(row.actor_id)}" target="_blank" rel="noopener noreferrer">${escapeHtml(row.actor_id)}</a>
          <time datetime="${escapeHtml(row.received_at)}">${escapeHtml(formatDisplayDate(row.received_at, true))}</time>
        </div>
        <div class="prose">${replyHtml || `<p>Replied via ActivityPub.</p>`}</div>
      </li>`;
    })
    .join("\n");

  const repliesSection =
    config.enable_comments && replies.length > 0
      ? `<section style="margin-top:2.5rem" aria-labelledby="replies-heading">
          <h2 id="replies-heading" style="font-size:1.25rem;margin-bottom:1rem">Fediverse Replies (${replies.length})</h2>
          <ul class="post-list">${replyItemsHtml}</ul>
        </section>`
      : "";

  const approvedWebmentions = webmentions.filter((wm) => wm.status === "approved");
  const webmentionItemsHtml = approvedWebmentions
    .map((wm) => {
      const safeHref = safeHttpHref(wm.source_url);
      const authorLabel = wm.author_name?.trim() || getSourceHostLabel(wm.source_url);
      const dateStr = wm.verified_at || wm.created_at;
      const sourceLinkHtml = safeHref
        ? `<a href="${escapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer ugc">${escapeHtml(authorLabel)}</a>`
        : `<span>${escapeHtml(authorLabel)}</span>`;
      return `<li class="card">
        <div class="post-meta">
          ${sourceLinkHtml}
          <span class="field-hint">${escapeHtml(getSourceHostLabel(wm.source_url))}</span>
          <time datetime="${escapeHtml(dateStr)}">${escapeHtml(formatDisplayDate(dateStr, true))}</time>
        </div>
        ${wm.excerpt ? `<p class="post-excerpt" style="margin-bottom:0">${escapeHtml(wm.excerpt)}</p>` : `<p class="post-excerpt" style="margin-bottom:0">Mentioned this post.</p>`}
      </li>`;
    })
    .join("\n");

  const webmentionsSection =
    approvedWebmentions.length > 0
      ? `<section style="margin-top:2.5rem" aria-labelledby="webmentions-heading">
          <h2 id="webmentions-heading" style="font-size:1.25rem;margin-bottom:1rem">Webmentions (${approvedWebmentions.length})</h2>
          <ul class="post-list">${webmentionItemsHtml}</ul>
        </section>`
      : "";

  const adjacentNav =
    adjacent.newer || adjacent.older
      ? `<nav class="article-nav" aria-label="Post navigation">
          ${
            adjacent.newer
              ? `<a class="article-nav-card" href="/post/${encodeURIComponent(adjacent.newer.slug)}">
                  <span class="article-nav-label">← Newer post</span>
                  <strong>${escapeHtml(adjacent.newer.title)}</strong>
                </a>`
              : `<span></span>`
          }
          ${
            adjacent.older
              ? `<a class="article-nav-card" href="/post/${encodeURIComponent(adjacent.older.slug)}" style="text-align:end">
                  <span class="article-nav-label">Older post →</span>
                  <strong>${escapeHtml(adjacent.older.title)}</strong>
                </a>`
              : `<span></span>`
          }
        </nav>`
      : "";

  const bodyHtml = `<div class="reading-column">
    <article class="card">
      <header class="article-header">
        <h1 class="article-title">${escapeHtml(post.title)}</h1>
        <div class="post-meta">
          <span>By ${escapeHtml(post.author_name || post.author_email)}</span>
          <time datetime="${escapeHtml(post.published_at)}">${escapeHtml(formatDisplayDate(post.published_at, true))}</time>
          <span>${escapeHtml(reading.label)} (${reading.words} words)</span>
        </div>
        ${
          activityCounts.likes + activityCounts.shares + activityCounts.replies > 0
            ? `<div class="inline-actions" aria-label="ActivityPub engagement">
                ${activityCounts.likes > 0 ? `<span class="badge">❤️ ${activityCounts.likes} Likes</span>` : ""}
                ${activityCounts.shares > 0 ? `<span class="badge">🔄 ${activityCounts.shares} Boosts</span>` : ""}
                ${activityCounts.replies > 0 ? `<span class="badge">💬 ${activityCounts.replies} Replies</span>` : ""}
              </div>`
            : ""
        }
      </header>

      <div class="prose">
        ${bodyContent}
      </div>

      <footer class="article-footer">
        <a href="/">← All posts</a>
        <div class="inline-actions">
          <button type="button" id="share-post-btn" class="btn btn-sm">Share link</button>
          <a class="btn btn-sm" href="/admin?tab=editor&slug=${encodeURIComponent(post.slug)}">Edit in Studio</a>
        </div>
      </footer>
    </article>
    ${repliesSection}
    ${webmentionsSection}
    ${adjacentNav}
  </div>`;

  const shareScript = `<script>
(() => {
  const btn = document.getElementById("share-post-btn");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    const title = ${JSON.stringify(post.title)};
    const url = window.location.href;
    if (navigator.share) {
      try { await navigator.share({ title, url }); return; } catch {}
    }
    try {
      await navigator.clipboard.writeText(url);
      btn.textContent = "Copied!";
      setTimeout(() => { btn.textContent = "Share link"; }, 2000);
    } catch {}
  });
})();
</script>`;

  return renderPageShell({
    title: post.title,
    description,
    canonicalUrl,
    baseUrl,
    config,
    ogType: "article",
    ogImage,
    markdownUrl,
    bodyHtml,
    extraScripts: [shareScript],
  });
}

export function renderSearchPage(opts: {
  query: string;
  posts: BlogPost[];
  baseUrl: string;
  config: BlogConfig;
}): string {
  const { query, posts, baseUrl, config } = opts;

  const resultsHtml = posts
    .map(
      (post) => `<li>
        <article class="card">
          <h2 class="post-card-title">
            <a href="/post/${encodeURIComponent(post.slug)}">${escapeHtml(post.title)}</a>
          </h2>
          <div class="post-meta">
            <span>By ${escapeHtml(post.author_name || post.author_email)}</span>
            <time datetime="${escapeHtml(post.published_at)}">${escapeHtml(formatDisplayDate(post.published_at))}</time>
          </div>
          <p class="post-excerpt">${escapeHtml(truncateHTML(post.content, 220))}</p>
        </article>
      </li>`,
    )
    .join("\n");

  const bodyHtml = `<div class="reading-column">
    <h1 style="font-family:var(--font-serif);margin-top:0">Search Posts</h1>
    <form id="live-search-form" action="/search" method="get" role="search" style="display:flex;gap:0.5rem;margin-bottom:1.25rem">
      <label for="search-input" class="visually-hidden">Search query</label>
      <input id="search-input" class="input" type="search" name="q" value="${escapeHtml(query)}" placeholder="Search titles, content, or author…" autocomplete="off">
      <button type="submit" class="btn btn-primary">Search</button>
    </form>

    <p id="search-status" role="status" aria-live="polite" class="field-hint">
      ${query ? `Found ${posts.length} matching post${posts.length === 1 ? "" : "s"} for "${escapeHtml(query)}".` : "Enter keywords to search across all published posts."}
    </p>

    <ul id="search-results" class="post-list">
      ${resultsHtml}
    </ul>
  </div>`;

  const liveSearchScript = `<script>
(() => {
  const input = document.getElementById("search-input");
  const list = document.getElementById("search-results");
  const status = document.getElementById("search-status");
  if (!input || !list || !status) return;
  let timer = null;
  function esc(str) {
    return String(str).replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  }
  input.addEventListener("input", () => {
    clearTimeout(timer);
    const q = input.value.trim();
    timer = setTimeout(async () => {
      const url = new URL(window.location.href);
      if (q) url.searchParams.set("q", q);
      else url.searchParams.delete("q");
      history.replaceState(null, "", url.toString());
      if (!q) {
        list.innerHTML = "";
        status.textContent = "Enter keywords to search across all published posts.";
        return;
      }
      const res = await fetch("/api/search?q=" + encodeURIComponent(q));
      if (!res.ok) return;
      const data = await res.json();
      const items = data.posts || [];
      status.textContent = "Found " + items.length + " matching post" + (items.length === 1 ? "" : "s") + ' for "' + q + '".';
      list.innerHTML = items.map((p) =>
        '<li><article class="card"><h2 class="post-card-title"><a href="/post/' + encodeURIComponent(p.slug) + '">' + esc(p.title) + '</a></h2><div class="post-meta"><span>By ' + esc(p.author_name || p.author_email) + '</span><span>' + esc(p.display_date) + '</span></div><p class="post-excerpt">' + esc(p.excerpt) + '</p></article></li>'
      ).join("");
    }, 220);
  });
})();
</script>`;

  return renderPageShell({
    title: query ? `Search: ${query}` : "Search",
    description: `Search posts on ${config.blog_title}`,
    canonicalUrl: query ? `${baseUrl}/search?q=${encodeURIComponent(query)}` : `${baseUrl}/search`,
    baseUrl,
    config,
    currentNav: "search",
    bodyHtml,
    extraScripts: [liveSearchScript],
  });
}

export function renderArchivePage(opts: {
  buckets: ArchiveBucket[];
  posts: BlogPost[];
  selectedYear?: string;
  selectedMonth?: string;
  baseUrl: string;
  config: BlogConfig;
}): string {
  const { buckets, posts, selectedYear, selectedMonth, baseUrl, config } = opts;
  const heading = selectedYear && selectedMonth
    ? `Archive: ${formatMonthYear(selectedYear, selectedMonth)}`
    : selectedYear
      ? `Archive: ${selectedYear}`
      : "Blog Archive";

  const bucketLinks = buckets
    .map((b) => {
      const active = b.year === selectedYear && b.month === selectedMonth;
      return `<li><a class="badge" style="text-decoration:none;${active ? "background:var(--accent);color:var(--accent-contrast);" : ""}" href="/archive/${encodeURIComponent(b.year)}/${encodeURIComponent(b.month)}">${escapeHtml(formatMonthYear(b.year, b.month))} (${b.count})</a></li>`;
    })
    .join("\n");

  const postsList = posts
    .map(
      (post) => `<li>
        <article class="card">
          <h2 class="post-card-title"><a href="/post/${encodeURIComponent(post.slug)}">${escapeHtml(post.title)}</a></h2>
          <div class="post-meta">
            <span>By ${escapeHtml(post.author_name || post.author_email)}</span>
            <time datetime="${escapeHtml(post.published_at)}">${escapeHtml(formatDisplayDate(post.published_at))}</time>
            <span>${escapeHtml(estimateReadingTime(post.content).label)}</span>
          </div>
          <p class="post-excerpt">${escapeHtml(truncateHTML(post.content, 200))}</p>
        </article>
      </li>`,
    )
    .join("\n");

  const bodyHtml = `<div class="reading-column">
    <h1 style="font-family:var(--font-serif);margin-top:0">${escapeHtml(heading)}</h1>
    <ul class="inline-actions" style="list-style:none;padding:0;margin:0 0 1.75rem">
      <li><a class="badge" style="text-decoration:none" href="/archive">All months</a></li>
      ${bucketLinks}
    </ul>
    <ul class="post-list">${postsList || `<li class="card">No posts in this period.</li>`}</ul>
  </div>`;

  return renderPageShell({
    title: heading,
    description: `Chronological archive of ${config.blog_title}`,
    canonicalUrl: selectedYear
      ? `${baseUrl}/archive/${selectedYear}${selectedMonth ? `/${selectedMonth}` : ""}`
      : `${baseUrl}/archive`,
    baseUrl,
    config,
    currentNav: "archive",
    bodyHtml,
  });
}

export function renderFollowersPage(opts: {
  followers: ActivityPubFollower[];
  followerCount: number;
  baseUrl: string;
  domain: string;
  config: BlogConfig;
}): string {
  const { followers, followerCount, baseUrl, domain, config } = opts;

  const listHtml =
    followers.length === 0
      ? `<div class="card" style="text-align:center">
          <h2>No followers yet</h2>
          <p class="post-excerpt">Follow <code>@blog@${escapeHtml(domain)}</code> from Mastodon or any ActivityPub server.</p>
        </div>`
      : `<ul class="follower-list">
          ${followers
            .map((f) => {
              const display = f.actor_display_name || f.actor_username || "Unknown User";
              const initial = display.slice(0, 1).toUpperCase();
              const avatarHtml = f.actor_icon_url
                ? `<img class="avatar" src="${escapeHtml(f.actor_icon_url)}" alt="${escapeHtml(display)}" loading="lazy">`
                : `<span class="avatar" aria-hidden="true">${escapeHtml(initial)}</span>`;
              return `<li class="follower-card">
                ${avatarHtml}
                <div style="flex:1;min-width:0">
                  <div style="font-weight:600">${escapeHtml(display)}</div>
                  <div class="field-hint">
                    ${f.actor_username ? `@${escapeHtml(f.actor_username)}` : ""}${f.actor_domain ? ` · ${escapeHtml(f.actor_domain)}` : ""} · Followed ${escapeHtml(formatDisplayDate(f.followed_at))}
                  </div>
                </div>
                <a class="btn btn-sm" href="${escapeHtml(f.actor_id)}" target="_blank" rel="noopener noreferrer">Profile</a>
              </li>`;
            })
            .join("\n")}
        </ul>`;

  const bodyHtml = `<div class="reading-column">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:1rem;flex-wrap:wrap;margin-bottom:1.25rem">
      <h1 style="font-family:var(--font-serif);margin:0">Fediverse Followers</h1>
      <span class="badge badge-success">👥 ${followerCount} follower${followerCount === 1 ? "" : "s"}</span>
    </div>
    <p class="post-excerpt">Follow <code>@blog@${escapeHtml(domain)}</code> from Mastodon or any compatible ActivityPub server.</p>
    ${listHtml}
    <div style="margin-top:1.75rem" class="inline-actions">
      <a href="/api/followers" class="btn btn-sm">Followers JSON API</a>
      <a href="/followers" class="btn btn-sm">ActivityPub Collection</a>
    </div>
  </div>`;

  return renderPageShell({
    title: "Followers",
    description: `ActivityPub followers for ${config.blog_title}`,
    canonicalUrl: `${baseUrl}/followers-list`,
    baseUrl,
    config,
    currentNav: "followers",
    bodyHtml,
  });
}

export function renderActorPage(opts: {
  baseUrl: string;
  domain: string;
  config: BlogConfig;
}): string {
  const { baseUrl, domain, config } = opts;
  const bodyHtml = `<div class="reading-column">
    <article class="card">
      <h1 style="font-family:var(--font-serif);margin-top:0">${escapeHtml(config.blog_title)} — ActivityPub Actor</h1>
      <p>${escapeHtml(config.blog_description)}</p>
      <h2>Follow from Mastodon</h2>
      <p>Search for <code>@blog@${escapeHtml(domain)}</code> in your Fediverse client.</p>
      <h2>Endpoints</h2>
      <ul>
        <li><strong>Actor:</strong> <a href="/actor">${escapeHtml(baseUrl)}/actor</a></li>
        <li><strong>Inbox:</strong> <code>${escapeHtml(baseUrl)}/inbox</code></li>
        <li><strong>Outbox:</strong> <a href="/outbox">${escapeHtml(baseUrl)}/outbox</a></li>
        <li><strong>Followers:</strong> <a href="/followers">${escapeHtml(baseUrl)}/followers</a></li>
      </ul>
    </article>
  </div>`;

  return renderPageShell({
    title: "ActivityPub Profile",
    description: `ActivityPub profile for @blog@${domain}`,
    canonicalUrl: `${baseUrl}/actor`,
    baseUrl,
    config,
    bodyHtml,
  });
}

export function renderVerificationResultPage(opts: {
  success: boolean;
  title: string;
  message: string;
  postUrl?: string;
  baseUrl: string;
  config: BlogConfig;
}): string {
  const { success, title, message, postUrl, baseUrl, config } = opts;
  const bodyHtml = `<div class="reading-column">
    <article class="card" style="text-align:center">
      <div class="badge ${success ? "badge-success" : "badge-danger"}" style="margin-bottom:1rem">
        ${success ? "✅ Verified" : "❌ Verification Failed"}
      </div>
      <h1 style="font-family:var(--font-serif);margin-top:0">${escapeHtml(title)}</h1>
      <p>${escapeHtml(message)}</p>
      <div class="inline-actions" style="justify-content:center;margin-top:1.5rem">
        ${postUrl ? `<a class="btn btn-primary" href="${escapeHtml(postUrl)}">View Published Post</a>` : ""}
        <a class="btn" href="/">← Back to Blog</a>
      </div>
    </article>
  </div>`;

  return renderPageShell({
    title,
    description: message,
    canonicalUrl: `${baseUrl}/verify-email`,
    baseUrl,
    config,
    bodyHtml,
  });
}

export function renderNotFoundPage(baseUrl: string, config: BlogConfig): string {
  const bodyHtml = `<div class="reading-column">
    <article class="card" style="text-align:center">
      <h1 style="font-family:var(--font-serif);margin-top:0">Page Not Found</h1>
      <p class="post-excerpt">The requested page or post could not be found.</p>
      <a class="btn btn-primary" href="/">← Back to Blog</a>
    </article>
  </div>`;

  return renderPageShell({
    title: "Not Found",
    description: "The requested page could not be found.",
    canonicalUrl: baseUrl,
    baseUrl,
    config,
    bodyHtml,
  });
}
