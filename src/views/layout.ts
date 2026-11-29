import type { BlogConfig } from "../types.ts";
import { sanitizeCustomCss } from "../lib/html-sanitizer.ts";
import { escapeHtml } from "../lib/utils.ts";

export type NavSection = "home" | "archive" | "search" | "followers" | "admin";

export interface PageShellOptions {
  title: string;
  description: string;
  canonicalUrl: string;
  baseUrl: string;
  config: BlogConfig;
  currentNav?: NavSection;
  isHome?: boolean;
  ogType?: "website" | "article";
  ogImage?: string;
  markdownUrl?: string;
  bodyHtml: string;
  extraScripts?: string[];
}

const THEME_INIT_SCRIPT = `<script>
{
  const saved = localStorage.getItem("color-scheme");
  if (saved === "light" || saved === "dark") {
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) meta.setAttribute("content", saved);
    document.documentElement.style.colorScheme = saved;
  }
}
</script>`;

const THEME_TOGGLE_SCRIPT = `<script>
(() => {
  const btn = document.getElementById("theme-toggle");
  if (!btn) return;
  const meta = document.querySelector('meta[name="color-scheme"]');
  const mq = window.matchMedia("(prefers-color-scheme: dark)");

  function effectiveScheme() {
    const saved = localStorage.getItem("color-scheme");
    if (saved === "light" || saved === "dark") return saved;
    return mq.matches ? "dark" : "light";
  }

  function applyScheme(saved) {
    if (saved === "light" || saved === "dark") {
      if (meta) meta.setAttribute("content", saved);
      document.documentElement.style.colorScheme = saved;
    } else {
      if (meta) meta.setAttribute("content", "light dark");
      document.documentElement.style.colorScheme = "light dark";
    }
    syncButton();
  }

  function syncButton() {
    const saved = localStorage.getItem("color-scheme");
    const isPinned = saved === "light" || saved === "dark";
    const current = effectiveScheme();
    btn.setAttribute("aria-pressed", String(isPinned));
    btn.textContent = current === "dark" ? "☀️ Light" : "🌙 Dark";
    btn.title = isPinned ? "Reset to system color scheme" : "Switch color scheme";
  }

  btn.addEventListener("click", () => {
    const saved = localStorage.getItem("color-scheme");
    if (saved === "light" || saved === "dark") {
      localStorage.removeItem("color-scheme");
      applyScheme(null);
    } else {
      const next = mq.matches ? "light" : "dark";
      localStorage.setItem("color-scheme", next);
      applyScheme(next);
    }
  });

  mq.addEventListener("change", () => {
    if (!localStorage.getItem("color-scheme")) syncButton();
  });

  syncButton();
})();
</script>`;

export function renderPageShell(opts: PageShellOptions): string {
  const {
    title,
    description,
    canonicalUrl,
    baseUrl,
    config,
    currentNav,
    isHome = false,
    ogType = "website",
    ogImage,
    markdownUrl,
    bodyHtml,
    extraScripts = [],
  } = opts;

  const customCss = sanitizeCustomCss(config.custom_css);
  const fullTitle = isHome ? config.blog_title : `${title} | ${config.blog_title}`;
  const iconEmoji = config.blog_icon || "📧";
  const brandTitleTag = isHome
    ? `<h1 class="brand-title">${escapeHtml(config.blog_title)}</h1>`
    : `<span class="brand-title">${escapeHtml(config.blog_title)}</span>`;

  const navLink = (href: string, label: string, key: NavSection) =>
    `<li><a class="nav-link" href="${href}"${currentNav === key ? ' aria-current="page"' : ""}>${label}</a></li>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="color-scheme" content="light dark">
  ${THEME_INIT_SCRIPT}
  <title>${escapeHtml(fullTitle)}</title>
  <meta name="description" content="${escapeHtml(description)}">
  <meta name="author" content="${escapeHtml(config.author_name)}">
  <link rel="canonical" href="${escapeHtml(canonicalUrl)}">

  <meta property="og:type" content="${ogType}">
  <meta property="og:url" content="${escapeHtml(canonicalUrl)}">
  <meta property="og:title" content="${escapeHtml(fullTitle)}">
  <meta property="og:description" content="${escapeHtml(description)}">
  ${ogImage ? `<meta property="og:image" content="${escapeHtml(ogImage)}">` : ""}

  <meta name="twitter:card" content="${ogImage ? "summary_large_image" : "summary"}">
  <meta name="twitter:url" content="${escapeHtml(canonicalUrl)}">
  <meta name="twitter:title" content="${escapeHtml(fullTitle)}">
  <meta name="twitter:description" content="${escapeHtml(description)}">
  ${config.twitter_handle ? `<meta name="twitter:creator" content="@${escapeHtml(config.twitter_handle.replace(/^@/, ""))}">` : ""}

  <link rel="alternate" type="application/rss+xml" title="${escapeHtml(config.blog_title)} RSS Feed" href="${escapeHtml(`${baseUrl}/rss`)}">
  <link rel="alternate" type="application/atom+xml" title="${escapeHtml(config.blog_title)} Atom Feed" href="${escapeHtml(`${baseUrl}/feed.xml`)}">
  <link rel="alternate" type="application/feed+json" title="${escapeHtml(config.blog_title)} JSON Feed" href="${escapeHtml(`${baseUrl}/feed.json`)}">
  <link rel="alternate" type="application/activity+json" href="${escapeHtml(`${baseUrl}/actor`)}">
  ${markdownUrl ? `<link rel="alternate" type="text/markdown" href="${escapeHtml(markdownUrl)}">` : ""}
  <link rel="webmention" href="${escapeHtml(`${baseUrl}/webmention`)}">
  <link rel="icon" href="data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><text y=%22.9em%22 font-size=%2290%22>${encodeURIComponent(iconEmoji)}</text></svg>">

  <link rel="stylesheet" href="/styles.css">
  ${customCss ? `<style>${customCss}</style>` : ""}
</head>
<body>
  <a href="#main-content" class="skip-link visually-hidden">Skip to content</a>

  <header class="site-header">
    <div class="container header-inner">
      <a href="/" class="brand">
        <span class="brand-icon" aria-hidden="true">${escapeHtml(iconEmoji)}</span>
        <span>
          ${brandTitleTag}
          <span class="brand-tagline" style="display:block">${escapeHtml(config.blog_tagline)}</span>
        </span>
      </a>

      <nav class="site-nav" aria-label="Primary">
        <ul class="nav-list">
          ${navLink("/", "Posts", "home")}
          ${navLink("/archive", "Archive", "archive")}
          ${navLink("/search", "Search", "search")}
          ${navLink("/followers-list", "Followers", "followers")}
          <li><a class="nav-link" href="/rss">RSS</a></li>
          ${navLink("/admin", "Studio", "admin")}
        </ul>
        <button type="button" id="theme-toggle" class="theme-toggle" aria-pressed="false">🌙 Dark</button>
      </nav>
    </div>
  </header>

  <main id="main-content" tabindex="-1" class="site-main">
    <div class="container">
      ${bodyHtml}
    </div>
  </main>

  <footer class="site-footer">
    <div class="container footer-inner">
      <p style="margin:0">
        © ${new Date().getUTCFullYear()} ${escapeHtml(config.blog_title)} · ${escapeHtml(config.blog_footer_text)}
      </p>
      <div class="inline-actions">
        <a href="/rss">RSS</a>
        <span aria-hidden="true">·</span>
        <a href="/feed.xml">Atom</a>
        <span aria-hidden="true">·</span>
        <a href="/feed.json">JSON Feed</a>
        ${config.mastodon_url ? `<span aria-hidden="true">·</span><a href="${escapeHtml(config.mastodon_url)}" target="_blank" rel="noopener noreferrer">Mastodon</a>` : ""}
        ${config.github_url ? `<span aria-hidden="true">·</span><a href="${escapeHtml(config.github_url)}" target="_blank" rel="noopener noreferrer">GitHub</a>` : ""}
      </div>
    </div>
  </footer>

  ${THEME_TOGGLE_SCRIPT}
  ${extraScripts.join("\n")}
</body>
</html>`;
}
