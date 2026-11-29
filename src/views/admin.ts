import type {
  ActivityPubFollower,
  BlogConfig,
  BlogImage,
  BlogPost,
  DraftPost,
  SyndicationLog,
  Webmention,
} from "../types.ts";
import type { AdminSession } from "../lib/auth.ts";
import { escapeHtml, formatDisplayDate } from "../lib/utils.ts";
import { renderPageShell } from "./layout.ts";

export type AdminTab = "posts" | "editor" | "drafts" | "webmentions" | "images" | "config" | "federation";

export function renderAdminLoginPage(opts: {
  nextUrl: string;
  errorMessage?: string;
  isConfigured: boolean;
  baseUrl: string;
  config: BlogConfig;
}): string {
  const { nextUrl, errorMessage, isConfigured, baseUrl, config } = opts;

  const bodyHtml = `<div class="reading-column">
    <article class="card">
      <h1 style="font-family:var(--font-serif);margin-top:0">Admin Studio Sign In</h1>
      <p class="post-excerpt">Sign in with your admin or upload password to manage posts, drafts, R2 images, and federation settings.</p>

      ${
        !isConfigured
          ? `<div class="alert alert-danger" role="alert">
              ❌ Neither <code>ADMIN_PASSWORD</code> nor <code>UPLOAD_PASSWORD</code> is configured on this Worker.
            </div>`
          : ""
      }

      ${
        errorMessage
          ? `<div class="alert alert-danger" role="alert">
              ❌ ${escapeHtml(errorMessage)}
            </div>`
          : ""
      }

      <form method="post" action="/admin/login" class="form-grid">
        <input type="hidden" name="next" value="${escapeHtml(nextUrl)}">
        <div class="form-field">
          <label for="admin-password">Password</label>
          <span id="admin-password-hint" class="field-hint">Sets an HttpOnly signed session cookie (no URL password parameters).</span>
          <input id="admin-password" name="password" type="password" class="input" autocomplete="current-password" aria-describedby="admin-password-hint" required>
        </div>
        <div>
          <button type="submit" class="btn btn-primary" ${!isConfigured ? "disabled" : ""}>Sign In</button>
        </div>
      </form>
    </article>
  </div>`;

  return renderPageShell({
    title: "Admin Studio Sign In",
    description: "Sign in to Postherous Admin Studio",
    canonicalUrl: `${baseUrl}/admin/login`,
    baseUrl,
    config,
    currentNav: "admin",
    bodyHtml,
  });
}

export function renderAdminStudioPage(opts: {
  session: AdminSession;
  activeTab: AdminTab;
  posts: BlogPost[];
  drafts: DraftPost[];
  webmentions?: Webmention[];
  images: BlogImage[];
  followers: ActivityPubFollower[];
  syndicationLogs: SyndicationLog[];
  config: BlogConfig;
  baseUrl: string;
  csrfToken?: string;
  initialEditPost?: BlogPost | null;
}): string {
  const {
    session,
    activeTab,
    posts,
    drafts,
    webmentions = [],
    images,
    followers,
    syndicationLogs,
    config,
    baseUrl,
    csrfToken = "",
    initialEditPost,
  } = opts;

  const isFullAdmin = session.role === "admin";
  const resolvedTab: AdminTab = isFullAdmin ? activeTab : "images";

  const tabButton = (tab: AdminTab, label: string) =>
    `<button type="button" role="tab" class="btn btn-sm tab-btn" data-tab-target="${tab}" aria-selected="${resolvedTab === tab ? "true" : "false"}">${label}</button>`;

  const postsPanel = isFullAdmin
    ? `<section data-tab-panel="posts" ${resolvedTab !== "posts" ? "hidden" : ""}>
        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:1rem;margin-bottom:1rem;flex-wrap:wrap">
            <h2 style="margin:0">Published Posts (${posts.length})</h2>
            <button type="button" class="btn btn-primary btn-sm" data-tab-target="editor" id="studio-create-post-shortcut">+ New Post</button>
          </div>
          <div class="data-table-wrap">
            <table class="data-table">
              <caption class="visually-hidden">Published blog posts</caption>
              <thead>
                <tr>
                  <th scope="col">Title</th>
                  <th scope="col">Slug</th>
                  <th scope="col">Published</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                ${posts
                  .map(
                    (post) => `<tr>
                      <td><a href="/post/${encodeURIComponent(post.slug)}">${escapeHtml(post.title)}</a></td>
                      <td><code>${escapeHtml(post.slug)}</code></td>
                      <td>${escapeHtml(formatDisplayDate(post.published_at))}</td>
                      <td>
                        <div class="inline-actions">
                          <button type="button" class="btn btn-sm" data-edit-slug="${escapeHtml(post.slug)}">Edit</button>
                          <button type="button" class="btn btn-sm btn-danger" data-delete-slug="${escapeHtml(post.slug)}">Delete</button>
                        </div>
                      </td>
                    </tr>`,
                  )
                  .join("\n")}
              </tbody>
            </table>
          </div>
        </div>
      </section>`
    : "";

  const editorPanel = isFullAdmin
    ? `<section data-tab-panel="editor" ${resolvedTab !== "editor" ? "hidden" : ""}>
        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:1rem;margin-bottom:1rem;flex-wrap:wrap">
            <div>
              <h2 style="margin:0">Post Editor</h2>
              <span id="editor-mode-badge" class="badge" style="margin-top:0.35rem">${initialEditPost ? `Editing: ${escapeHtml(initialEditPost.slug)}` : "Creating new post"}</span>
            </div>
            <button type="button" id="new-post-btn" class="btn btn-sm">Clear / New Post</button>
          </div>
          <form id="post-editor-form" class="form-grid">
            <input type="hidden" id="editor-slug" value="${initialEditPost ? escapeHtml(initialEditPost.slug) : ""}">
            <div class="form-field">
              <label for="editor-title">Title</label>
              <input id="editor-title" class="input" type="text" required value="${initialEditPost ? escapeHtml(initialEditPost.title) : ""}">
            </div>
            <div class="form-field">
              <label for="editor-type">Content Format</label>
              <select id="editor-type" class="select">
                <option value="html" ${!initialEditPost || initialEditPost.content_type === "html" ? "selected" : ""}>HTML</option>
                <option value="text" ${initialEditPost?.content_type === "text" ? "selected" : ""}>Plain Text</option>
              </select>
            </div>
            <div class="editor-split">
              <div class="form-field">
                <label for="editor-content">Content</label>
                <textarea id="editor-content" class="textarea" required>${initialEditPost ? escapeHtml(initialEditPost.content) : ""}</textarea>
              </div>
              <div class="form-field">
                <label for="editor-preview">Live Preview</label>
                <div id="editor-preview" class="preview-pane prose" tabindex="0"></div>
              </div>
            </div>
            <div id="editor-syndicate-row" class="checkbox-row" ${initialEditPost ? "hidden" : ""}>
              <input id="editor-syndicate" type="checkbox" checked>
              <label for="editor-syndicate">Syndicate new post to ActivityPub, Bluesky, and WebSub</label>
            </div>
            <div>
              <button type="submit" class="btn btn-primary">Save Post</button>
            </div>
          </form>
        </div>
      </section>`
    : "";

  const draftsPanel = isFullAdmin
    ? `<section data-tab-panel="drafts" ${resolvedTab !== "drafts" ? "hidden" : ""}>
        <div class="card">
          <h2 style="margin-top:0">Pending Email Drafts (${drafts.length})</h2>
          ${
            drafts.length === 0
              ? `<p class="post-excerpt">No pending unverified email drafts.</p>`
              : `<div class="data-table-wrap">
                  <table class="data-table">
                    <caption class="visually-hidden">Pending email drafts</caption>
                    <thead>
                      <tr>
                        <th scope="col">Title</th>
                        <th scope="col">Author</th>
                        <th scope="col">Expires</th>
                        <th scope="col">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${drafts
                        .map(
                          (d) => `<tr>
                            <td>${escapeHtml(d.title)}</td>
                            <td>${escapeHtml(d.author_email)}</td>
                            <td>${escapeHtml(formatDisplayDate(d.expires_at, true))}</td>
                            <td>
                              <div class="inline-actions">
                                <button type="button" class="btn btn-primary btn-sm" data-publish-draft="${d.id}">Publish Now</button>
                                <button type="button" class="btn btn-sm btn-danger" data-delete-draft="${d.id}">Discard</button>
                              </div>
                            </td>
                          </tr>`,
                        )
                        .join("\n")}
                    </tbody>
                  </table>
                </div>`
          }
        </div>
      </section>`
    : "";

  const pendingWebmentionsCount = webmentions.filter((w) => w.status === "pending").length;
  const webmentionsPanel = isFullAdmin
    ? `<section data-tab-panel="webmentions" ${resolvedTab !== "webmentions" ? "hidden" : ""}>
        <div class="card">
          <h2 style="margin-top:0">Webmentions Moderation (${webmentions.length})</h2>
          ${
            webmentions.length === 0
              ? `<p class="post-excerpt">No webmentions received yet.</p>`
              : `<div class="data-table-wrap">
                  <table class="data-table">
                    <caption class="visually-hidden">Webmentions queue</caption>
                    <thead>
                      <tr>
                        <th scope="col">Post</th>
                        <th scope="col">Source &amp; Author</th>
                        <th scope="col">Excerpt</th>
                        <th scope="col">Status</th>
                        <th scope="col">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${webmentions
                        .map((wm) => {
                          let safeSource = "";
                          try {
                            const u = new URL(wm.source_url);
                            if (u.protocol === "http:" || u.protocol === "https:") safeSource = u.href;
                          } catch {}
                          const statusBadgeClass =
                            wm.status === "approved"
                              ? "badge-success"
                              : wm.status === "rejected"
                                ? "badge-danger"
                                : "badge-warn";
                          return `<tr>
                            <td><a href="/post/${encodeURIComponent(wm.post_slug)}"><code>${escapeHtml(wm.post_slug)}</code></a></td>
                            <td style="overflow-wrap:anywhere">
                              ${safeSource ? `<a href="${escapeHtml(safeSource)}" target="_blank" rel="noopener noreferrer">${escapeHtml(safeSource)}</a>` : escapeHtml(wm.source_url)}
                              ${wm.author_name ? `<div class="field-hint">By ${escapeHtml(wm.author_name)}</div>` : ""}
                            </td>
                            <td style="overflow-wrap:anywhere">${escapeHtml(wm.excerpt || "—")}</td>
                            <td><span class="badge ${statusBadgeClass}">${escapeHtml(wm.status)}</span></td>
                            <td>
                              <div class="inline-actions">
                                ${wm.status !== "approved" ? `<button type="button" class="btn btn-primary btn-sm" data-approve-webmention="${wm.id}">Approve</button>` : ""}
                                ${wm.status !== "rejected" ? `<button type="button" class="btn btn-sm" data-reject-webmention="${wm.id}">Reject</button>` : ""}
                                <button type="button" class="btn btn-sm btn-danger" data-delete-webmention="${wm.id}">Delete</button>
                              </div>
                            </td>
                          </tr>`;
                        })
                        .join("\n")}
                    </tbody>
                  </table>
                </div>`
          }
        </div>
      </section>`
    : "";

  const imagesPanel = `<section data-tab-panel="images" ${resolvedTab !== "images" ? "hidden" : ""}>
    <div class="card" style="margin-bottom:1.5rem">
      <h2 style="margin-top:0">Upload Images to R2</h2>
      <form id="image-upload-form" class="form-grid">
        <div id="image-dropzone" class="dropzone">
          <p style="margin:0 0 0.75rem">Drag and drop images here, or select files below (JPEG, PNG, GIF, WebP, AVIF, SVG up to 10 MB).</p>
          <label for="image-file-input" class="visually-hidden">Choose image file</label>
          <input id="image-file-input" type="file" accept="image/*" multiple>
        </div>
        <div class="form-field">
          <label for="image-alt-input">Alt Text (optional)</label>
          <input id="image-alt-input" class="input" type="text" placeholder="Descriptive alt text for accessibility">
        </div>
        <div class="form-field">
          <label for="image-post-slug">Link to Post (optional)</label>
          <select id="image-post-slug" class="select">
            <option value="">None</option>
            ${posts.map((p) => `<option value="${escapeHtml(p.slug)}">${escapeHtml(p.title)}</option>`).join("\n")}
          </select>
        </div>
        <div>
          <button type="submit" class="btn btn-primary">Upload to R2</button>
        </div>
      </form>
    </div>

    <div class="card">
      <h2 style="margin-top:0">R2 Image Library (${images.length})</h2>
      <ul class="image-grid">
        ${images
          .map((img) => {
            const url = `${baseUrl}/images/${encodeURIComponent(img.filename)}`;
            const sizeKb = Math.max(1, Math.round(img.file_size / 1024));
            return `<li class="image-card">
              <img src="/images/${encodeURIComponent(img.filename)}" alt="${escapeHtml(img.alt_text || img.original_filename)}" loading="lazy">
              <div class="image-card-body">
                <strong style="overflow-wrap:anywhere">${escapeHtml(img.original_filename)}</strong>
                <span class="field-hint">${escapeHtml(img.mime_type)} · ${sizeKb} KB</span>
                <div class="inline-actions">
                  <button type="button" class="btn btn-sm" data-copy-url="${escapeHtml(url)}">Copy URL</button>
                  <button type="button" class="btn btn-sm btn-danger" data-delete-image="${escapeHtml(img.filename)}">Delete</button>
                </div>
              </div>
            </li>`;
          })
          .join("\n")}
      </ul>
    </div>
  </section>`;

  const configPanel = isFullAdmin
    ? `<section data-tab-panel="config" ${resolvedTab !== "config" ? "hidden" : ""}>
        <div class="card">
          <h2 style="margin-top:0">Blog Configuration</h2>
          <form id="blog-config-form" class="form-grid">
            <div class="form-field">
              <label for="cfg-title">Blog Title</label>
              <input id="cfg-title" name="blog_title" class="input" type="text" value="${escapeHtml(config.blog_title)}" required>
            </div>
            <div class="form-field">
              <label for="cfg-tagline">Tagline</label>
              <input id="cfg-tagline" name="blog_tagline" class="input" type="text" value="${escapeHtml(config.blog_tagline)}">
            </div>
            <div class="form-field">
              <label for="cfg-desc">Description</label>
              <input id="cfg-desc" name="blog_description" class="input" type="text" value="${escapeHtml(config.blog_description)}">
            </div>
            <div class="form-field">
              <label for="cfg-footer">Footer Text</label>
              <input id="cfg-footer" name="blog_footer_text" class="input" type="text" value="${escapeHtml(config.blog_footer_text)}">
            </div>
            <div class="form-field">
              <label for="cfg-icon">Icon Emoji</label>
              <input id="cfg-icon" name="blog_icon" class="input" type="text" value="${escapeHtml(config.blog_icon)}">
            </div>
            <div class="form-field">
              <label for="cfg-author">Author Name</label>
              <input id="cfg-author" name="author_name" class="input" type="text" value="${escapeHtml(config.author_name)}">
            </div>
            <div class="form-field">
              <label for="cfg-mastodon-handle">Mastodon Handle</label>
              <input id="cfg-mastodon-handle" name="mastodon_handle" class="input" type="text" value="${escapeHtml(config.mastodon_handle)}">
            </div>
            <div class="form-field">
              <label for="cfg-mastodon-url">Mastodon URL</label>
              <input id="cfg-mastodon-url" name="mastodon_url" class="input" type="url" value="${escapeHtml(config.mastodon_url)}">
            </div>
            <div class="form-field">
              <label for="cfg-twitter">Twitter Handle</label>
              <input id="cfg-twitter" name="twitter_handle" class="input" type="text" value="${escapeHtml(config.twitter_handle)}">
            </div>
            <div class="form-field">
              <label for="cfg-github">GitHub URL</label>
              <input id="cfg-github" name="github_url" class="input" type="url" value="${escapeHtml(config.github_url)}">
            </div>
            <div class="form-field">
              <label for="cfg-ppp">Posts Per Page</label>
              <input id="cfg-ppp" name="posts_per_page" class="input" type="number" min="1" max="100" value="${config.posts_per_page}">
            </div>
            <div class="checkbox-row">
              <input id="cfg-fork" name="show_fork_link" type="checkbox" ${config.show_fork_link ? "checked" : ""}>
              <label for="cfg-fork">Show fork/source link</label>
            </div>
            <div class="checkbox-row">
              <input id="cfg-comments" name="enable_comments" type="checkbox" ${config.enable_comments ? "checked" : ""}>
              <label for="cfg-comments">Display ActivityPub replies on posts</label>
            </div>
            <div class="form-field">
              <label for="cfg-css">Custom CSS</label>
              <textarea id="cfg-css" name="custom_css" class="textarea" style="min-height:8rem">${escapeHtml(config.custom_css)}</textarea>
            </div>
            <div>
              <button type="submit" class="btn btn-primary">Save Configuration</button>
            </div>
          </form>
        </div>
      </section>`
    : "";

  const federationPanel = isFullAdmin
    ? `<section data-tab-panel="federation" ${resolvedTab !== "federation" ? "hidden" : ""}>
        <div class="card" style="margin-bottom:1.5rem">
          <h2 style="margin-top:0">Syndication Log (${syndicationLogs.length})</h2>
          ${
            syndicationLogs.length === 0
              ? `<p class="post-excerpt">No syndication deliveries logged yet.</p>`
              : `<div class="data-table-wrap">
                  <table class="data-table">
                    <caption class="visually-hidden">Recent syndication attempts</caption>
                    <thead>
                      <tr>
                        <th scope="col">Post</th>
                        <th scope="col">Service</th>
                        <th scope="col">Status</th>
                        <th scope="col">Target / Detail</th>
                        <th scope="col">Time</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${syndicationLogs
                        .map(
                          (log) => `<tr>
                            <td><code>${escapeHtml(log.post_slug)}</code></td>
                            <td>${escapeHtml(log.service)}</td>
                            <td><span class="badge ${log.status === "success" ? "badge-success" : log.status === "failed" ? "badge-danger" : "badge-warn"}">${log.status === "success" ? "✅" : log.status === "failed" ? "❌" : "⏭️"} ${escapeHtml(log.status)}</span></td>
                            <td>${escapeHtml([log.target, log.detail].filter(Boolean).join(" — ") || "—")}</td>
                            <td>${escapeHtml(formatDisplayDate(log.created_at, true))}</td>
                          </tr>`,
                        )
                        .join("\n")}
                    </tbody>
                  </table>
                </div>`
          }
        </div>

        <div class="card">
          <h2 style="margin-top:0">ActivityPub Followers (${followers.filter((f) => f.is_active === 1).length} active / ${followers.length} total)</h2>
          <div class="data-table-wrap">
            <table class="data-table">
              <caption class="visually-hidden">ActivityPub followers</caption>
              <thead>
                <tr>
                  <th scope="col">Handle</th>
                  <th scope="col">Domain</th>
                  <th scope="col">Status</th>
                  <th scope="col">Followed</th>
                </tr>
              </thead>
              <tbody>
                ${followers
                  .map(
                    (f) => `<tr>
                      <td><a href="${escapeHtml(f.actor_id)}" target="_blank" rel="noopener noreferrer">${escapeHtml(f.actor_display_name || f.actor_username || f.actor_id)}</a></td>
                      <td>${escapeHtml(f.actor_domain || "—")}</td>
                      <td><span class="badge ${f.is_active === 1 ? "badge-success" : "badge-warn"}">${f.is_active === 1 ? "✅ Active" : "⏸ Inactive"}</span></td>
                      <td>${escapeHtml(formatDisplayDate(f.followed_at))}</td>
                    </tr>`,
                  )
                  .join("\n")}
              </tbody>
            </table>
          </div>
        </div>
      </section>`
    : "";

  const bodyHtml = `<div id="admin-studio-root" data-csrf-token="${escapeHtml(csrfToken)}">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:1rem;flex-wrap:wrap;margin-bottom:1.25rem">
      <div>
        <h1 style="font-family:var(--font-serif);margin:0">Postherous Studio</h1>
        <p class="field-hint" style="margin:0.2rem 0 0">Signed in as <strong>${escapeHtml(session.sub)}</strong> (${escapeHtml(session.role)})</p>
      </div>
      <form method="post" action="/admin/logout">
        <button type="submit" class="btn btn-sm">Sign Out</button>
      </form>
    </div>

    <div id="admin-status" role="status" aria-live="polite" hidden></div>

    <div class="admin-tabs" role="tablist" aria-label="Studio sections">
      ${isFullAdmin ? tabButton("posts", `Posts (${posts.length})`) : ""}
      ${isFullAdmin ? tabButton("editor", "Editor") : ""}
      ${isFullAdmin ? tabButton("drafts", `Drafts (${drafts.length})`) : ""}
      ${isFullAdmin ? tabButton("webmentions", pendingWebmentionsCount > 0 ? `Webmentions (${pendingWebmentionsCount} pending)` : `Webmentions (${webmentions.length})`) : ""}
      ${tabButton("images", `R2 Images (${images.length})`)}
      ${isFullAdmin ? tabButton("config", "Config") : ""}
      ${isFullAdmin ? tabButton("federation", "Federation & Logs") : ""}
    </div>

    ${postsPanel}
    ${editorPanel}
    ${draftsPanel}
    ${webmentionsPanel}
    ${imagesPanel}
    ${configPanel}
    ${federationPanel}

    <dialog id="confirm-dialog" aria-labelledby="confirm-dialog-title">
      <h2 id="confirm-dialog-title" style="margin-top:0">Confirm Action</h2>
      <p id="confirm-dialog-message"></p>
      <div class="inline-actions" style="justify-content:flex-end;margin-top:1.25rem">
        <button type="button" class="btn" onclick="this.closest('dialog').close()">Cancel</button>
        <button type="button" id="confirm-dialog-accept" class="btn btn-danger">Confirm</button>
      </div>
    </dialog>
  </div>`;

  return renderPageShell({
    title: "Admin Studio",
    description: "Postherous Admin Studio",
    canonicalUrl: `${baseUrl}/admin`,
    baseUrl,
    config,
    currentNav: "admin",
    bodyHtml,
    extraScripts: [`<script src="/admin.js" defer></script>`],
  });
}
