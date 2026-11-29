(() => {
  const statusRegion = document.getElementById("admin-status");
  function announce(message, kind = "info") {
    if (!statusRegion) return;
    statusRegion.className = `alert ${kind === "error" ? "alert-danger" : kind === "success" ? "alert-success" : ""}`;
    statusRegion.textContent = message;
    statusRegion.hidden = false;
  }

  // Tab navigation
  const tabButtons = Array.from(document.querySelectorAll("[data-tab-target]"));
  const tabPanels = Array.from(document.querySelectorAll("[data-tab-panel]"));
  function activateTab(tabName) {
    for (const btn of tabButtons) {
      const active = btn.getAttribute("data-tab-target") === tabName;
      btn.setAttribute("aria-selected", active ? "true" : "false");
    }
    for (const panel of tabPanels) {
      const active = panel.getAttribute("data-tab-panel") === tabName;
      panel.hidden = !active;
    }
  }
  for (const btn of tabButtons) {
    btn.addEventListener("click", () => {
      const target = btn.getAttribute("data-tab-target");
      if (target) {
        activateTab(target);
        const url = new URL(window.location.href);
        url.searchParams.set("tab", target);
        history.replaceState(null, "", url.toString());
      }
    });
  }

  // Live post preview & editor
  const postForm = document.getElementById("post-editor-form");
  const slugInput = document.getElementById("editor-slug");
  const titleInput = document.getElementById("editor-title");
  const typeInput = document.getElementById("editor-type");
  const contentInput = document.getElementById("editor-content");
  const previewBox = document.getElementById("editor-preview");
  const modeBadge = document.getElementById("editor-mode-badge");
  const newPostBtn = document.getElementById("new-post-btn");
  const syndicateRow = document.getElementById("editor-syndicate-row");
  const syndicateCheck = document.getElementById("editor-syndicate");

  function renderPreview() {
    if (!previewBox || !contentInput) return;
    const raw = contentInput.value;
    if (typeInput && typeInput.value === "text") {
      previewBox.textContent = raw;
      return;
    }
    // Strip script/style/on* in client preview too (server re-sanitizes authoritatively)
    const template = document.createElement("template");
    template.innerHTML = raw;
    for (const el of template.content.querySelectorAll("script, style, iframe, object, embed, form")) {
      el.remove();
    }
    for (const el of template.content.querySelectorAll("*")) {
      for (const attr of Array.from(el.attributes)) {
        if (attr.name.toLowerCase().startsWith("on")) el.removeAttribute(attr.name);
      }
    }
    previewBox.replaceChildren(template.content);
  }

  if (contentInput) {
    contentInput.addEventListener("input", renderPreview);
    renderPreview();
  }
  if (typeInput) {
    typeInput.addEventListener("change", renderPreview);
  }

  async function loadPostIntoEditor(slug) {
    try {
      const res = await fetch(`/api/posts/${encodeURIComponent(slug)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const post = data.post;
      if (!post) throw new Error("Post not found");
      if (slugInput) slugInput.value = post.slug;
      if (titleInput) titleInput.value = post.title;
      if (typeInput) typeInput.value = post.content_type || "html";
      if (contentInput) contentInput.value = post.content;
      if (modeBadge) modeBadge.textContent = `Editing: ${post.slug}`;
      if (syndicateRow) syndicateRow.hidden = true;
      renderPreview();
      activateTab("editor");
      titleInput?.focus();
    } catch (err) {
      announce(`Failed to load post: ${err instanceof Error ? err.message : String(err)}`, "error");
    }
  }

  for (const btn of document.querySelectorAll("[data-edit-slug]")) {
    btn.addEventListener("click", () => {
      const slug = btn.getAttribute("data-edit-slug");
      if (slug) loadPostIntoEditor(slug);
    });
  }

  if (newPostBtn) {
    newPostBtn.addEventListener("click", () => {
      if (slugInput) slugInput.value = "";
      if (titleInput) titleInput.value = "";
      if (typeInput) typeInput.value = "html";
      if (contentInput) contentInput.value = "";
      if (modeBadge) modeBadge.textContent = "Creating new post";
      if (syndicateRow) syndicateRow.hidden = false;
      renderPreview();
      titleInput?.focus();
    });
  }

  if (postForm) {
    postForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const slug = slugInput?.value.trim() || "";
      const title = titleInput?.value.trim() || "";
      const content = contentInput?.value || "";
      const content_type = typeInput?.value === "text" ? "text" : "html";
      if (!title || !content.trim()) {
        announce("Title and content are required.", "error");
        return;
      }

      try {
        const isUpdate = Boolean(slug);
        const url = isUpdate ? `/api/posts/${encodeURIComponent(slug)}` : "/api/posts";
        const method = isUpdate ? "PUT" : "POST";
        const payload = isUpdate
          ? { title, content, content_type }
          : { title, content, content_type, syndicate: Boolean(syndicateCheck?.checked) };

        const res = await fetch(url, {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        announce(isUpdate ? `Updated "${data.post.title}"` : `Published "${data.post.title}"`, "success");
        setTimeout(() => window.location.reload(), 600);
      } catch (err) {
        announce(`Save failed: ${err instanceof Error ? err.message : String(err)}`, "error");
      }
    });
  }

  // Delete posts with confirmation dialog
  const confirmDialog = document.getElementById("confirm-dialog");
  const confirmMessage = document.getElementById("confirm-dialog-message");
  const confirmAccept = document.getElementById("confirm-dialog-accept");
  let pendingConfirmAction = null;

  function askConfirm(message, action) {
    if (!confirmDialog || typeof confirmDialog.showModal !== "function") {
      if (window.confirm(message)) action();
      return;
    }
    if (confirmMessage) confirmMessage.textContent = message;
    pendingConfirmAction = action;
    confirmDialog.showModal();
  }

  if (confirmAccept) {
    confirmAccept.addEventListener("click", async () => {
      confirmDialog?.close();
      if (pendingConfirmAction) {
        const fn = pendingConfirmAction;
        pendingConfirmAction = null;
        await fn();
      }
    });
  }

  for (const btn of document.querySelectorAll("[data-delete-slug]")) {
    btn.addEventListener("click", () => {
      const slug = btn.getAttribute("data-delete-slug");
      if (!slug) return;
      askConfirm(`Delete post "${slug}" permanently? This cannot be undone.`, async () => {
        const res = await fetch(`/api/posts/${encodeURIComponent(slug)}`, { method: "DELETE" });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          announce(data.error || `Delete failed (${res.status})`, "error");
          return;
        }
        announce(`Deleted post "${slug}".`, "success");
        setTimeout(() => window.location.reload(), 400);
      });
    });
  }

  // Draft publish / discard
  for (const btn of document.querySelectorAll("[data-publish-draft]")) {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-publish-draft");
      if (!id) return;
      const res = await fetch(`/api/drafts/${encodeURIComponent(id)}/publish`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        announce(data.error || "Failed to publish draft", "error");
        return;
      }
      announce(`Published draft "${data.post?.title || id}".`, "success");
      setTimeout(() => window.location.reload(), 500);
    });
  }

  for (const btn of document.querySelectorAll("[data-delete-draft]")) {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-delete-draft");
      if (!id) return;
      askConfirm("Discard this pending draft?", async () => {
        const res = await fetch(`/api/drafts/${encodeURIComponent(id)}`, { method: "DELETE" });
        if (!res.ok) {
          announce("Failed to discard draft.", "error");
          return;
        }
        announce("Draft discarded.", "success");
        setTimeout(() => window.location.reload(), 400);
      });
    });
  }

  // Webmentions moderation (with CSRF header)
  const studioRoot = document.getElementById("admin-studio-root");
  const csrfToken = studioRoot?.getAttribute("data-csrf-token") || "";
  function csrfHeaders() {
    return csrfToken ? { "X-CSRF-Token": csrfToken } : {};
  }

  for (const btn of document.querySelectorAll("[data-approve-webmention]")) {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-approve-webmention");
      if (!id) return;
      const res = await fetch(`/api/webmentions/${encodeURIComponent(id)}/approve`, {
        method: "POST",
        headers: csrfHeaders(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        announce(data.error || "Failed to approve webmention.", "error");
        return;
      }
      announce("Webmention approved.", "success");
      setTimeout(() => window.location.reload(), 400);
    });
  }

  for (const btn of document.querySelectorAll("[data-reject-webmention]")) {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-reject-webmention");
      if (!id) return;
      const res = await fetch(`/api/webmentions/${encodeURIComponent(id)}/reject`, {
        method: "POST",
        headers: csrfHeaders(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        announce(data.error || "Failed to reject webmention.", "error");
        return;
      }
      announce("Webmention rejected.", "success");
      setTimeout(() => window.location.reload(), 400);
    });
  }

  for (const btn of document.querySelectorAll("[data-delete-webmention]")) {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-delete-webmention");
      if (!id) return;
      askConfirm("Delete this webmention permanently?", async () => {
        const res = await fetch(`/api/webmentions/${encodeURIComponent(id)}`, {
          method: "DELETE",
          headers: csrfHeaders(),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          announce(data.error || "Failed to delete webmention.", "error");
          return;
        }
        announce("Webmention deleted.", "success");
        setTimeout(() => window.location.reload(), 400);
      });
    });
  }

  // Drag & drop R2 image upload
  const dropzone = document.getElementById("image-dropzone");
  const fileInput = document.getElementById("image-file-input");
  const uploadForm = document.getElementById("image-upload-form");
  const altInput = document.getElementById("image-alt-input");
  const postSlugSelect = document.getElementById("image-post-slug");

  async function uploadImageFile(file) {
    const formData = new FormData();
    formData.append("image", file);
    if (altInput?.value.trim()) formData.append("altText", altInput.value.trim());
    if (postSlugSelect?.value) formData.append("postSlug", postSlugSelect.value);

    const res = await fetch("/api/images/upload", {
      method: "POST",
      body: formData,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data.image;
  }

  if (dropzone && fileInput) {
    dropzone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropzone.classList.add("is-dragover");
    });
    dropzone.addEventListener("dragleave", () => dropzone.classList.remove("is-dragover"));
    dropzone.addEventListener("drop", async (e) => {
      e.preventDefault();
      dropzone.classList.remove("is-dragover");
      const files = Array.from(e.dataTransfer?.files || []);
      if (files.length === 0) return;
      try {
        for (const file of files) {
          await uploadImageFile(file);
        }
        announce(`Uploaded ${files.length} image(s) to R2.`, "success");
        setTimeout(() => window.location.reload(), 500);
      } catch (err) {
        announce(`Upload failed: ${err instanceof Error ? err.message : String(err)}`, "error");
      }
    });
  }

  if (uploadForm && fileInput) {
    uploadForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const files = Array.from(fileInput.files || []);
      if (files.length === 0) {
        announce("Choose an image file to upload.", "error");
        return;
      }
      try {
        for (const file of files) {
          await uploadImageFile(file);
        }
        announce(`Uploaded ${files.length} image(s) to R2.`, "success");
        setTimeout(() => window.location.reload(), 500);
      } catch (err) {
        announce(`Upload failed: ${err instanceof Error ? err.message : String(err)}`, "error");
      }
    });
  }

  for (const btn of document.querySelectorAll("[data-copy-url]")) {
    btn.addEventListener("click", async () => {
      const url = btn.getAttribute("data-copy-url");
      if (!url) return;
      await navigator.clipboard.writeText(url);
      announce(`Copied ${url}`, "success");
    });
  }

  for (const btn of document.querySelectorAll("[data-delete-image]")) {
    btn.addEventListener("click", () => {
      const filename = btn.getAttribute("data-delete-image");
      if (!filename) return;
      askConfirm(`Delete image "${filename}" from R2?`, async () => {
        const res = await fetch(`/api/images/${encodeURIComponent(filename)}`, { method: "DELETE" });
        if (!res.ok) {
          announce("Failed to delete image.", "error");
          return;
        }
        announce(`Deleted image "${filename}".`, "success");
        setTimeout(() => window.location.reload(), 400);
      });
    });
  }

  // Blog Config form
  const configForm = document.getElementById("blog-config-form");
  if (configForm) {
    configForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const formData = new FormData(configForm);
      const payload = {
        blog_title: String(formData.get("blog_title") || ""),
        blog_tagline: String(formData.get("blog_tagline") || ""),
        blog_description: String(formData.get("blog_description") || ""),
        blog_footer_text: String(formData.get("blog_footer_text") || ""),
        blog_icon: String(formData.get("blog_icon") || "📧"),
        author_name: String(formData.get("author_name") || ""),
        mastodon_handle: String(formData.get("mastodon_handle") || ""),
        mastodon_url: String(formData.get("mastodon_url") || ""),
        twitter_handle: String(formData.get("twitter_handle") || ""),
        github_url: String(formData.get("github_url") || ""),
        posts_per_page: Number(formData.get("posts_per_page") || 10),
        show_fork_link: formData.get("show_fork_link") === "on",
        enable_comments: formData.get("enable_comments") === "on",
        custom_css: String(formData.get("custom_css") || ""),
      };

      const res = await fetch("/api/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        announce(err.error || "Failed to save configuration.", "error");
        return;
      }
      announce("Blog configuration saved.", "success");
    });
  }
})();
