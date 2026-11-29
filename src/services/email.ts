import type { WorkerEnv } from "../types.ts";
import {
  cleanupExpiredDrafts,
  createDraftPost,
  createEmailVerification,
  generateUniqueSlug,
} from "../db/queries.ts";
import { sanitizeHtml } from "../lib/html-sanitizer.ts";
import { parseRawEmail } from "../lib/mime-parser.ts";
import {
  escapeHtml,
  extractAuthorName,
  extractEmailAddress,
  generateSecureHex,
  isHTML,
  logError,
  logInfo,
  resolveCanonicalBaseUrl,
  slugify,
  textToHTML,
} from "../lib/utils.ts";
import { processEmailAttachments, replaceImageReferencesInContent } from "./images.ts";

/**
 * Check if sender email matches comma-separated ALLOWED_EMAIL_ADDRESSES allowlist.
 */
export function isEmailAllowed(emailAddress: string, env: WorkerEnv): boolean {
  const rawAllowed = env.ALLOWED_EMAIL_ADDRESSES;
  if (!rawAllowed) return false;

  const allowedSet = new Set(
    rawAllowed
      .split(",")
      .map((entry) => extractEmailAddress(entry).trim().toLowerCase())
      .filter(Boolean),
  );

  if (allowedSet.size === 0) return false;
  const candidate = extractEmailAddress(emailAddress).trim().toLowerCase();
  return allowedSet.has(candidate);
}

/**
 * Inspect Cloudflare Email Routing `Authentication-Results` header for SPF/DKIM/DMARC.
 * Rejects messages that explicitly fail authentication when Authentication-Results is present.
 */
export function hasAcceptableEmailAuth(headers: Headers): {
  ok: boolean;
  reason?: string;
} {
  const authResults = headers.get("authentication-results");
  if (!authResults) {
    // Allow when header is absent (e.g. local/test harnesses); 24h email verification token still gates publishing.
    return { ok: true };
  }

  const lower = authResults.toLowerCase();
  const hasPass =
    /\bdkim=pass\b/.test(lower) ||
    /\bspf=pass\b/.test(lower) ||
    /\bdmarc=pass\b/.test(lower);

  if (hasPass) {
    return { ok: true };
  }

  const hasExplicitFail =
    /\bdmarc=fail\b/.test(lower) ||
    /\bspf=fail\b/.test(lower) ||
    /\bdkim=fail\b/.test(lower);

  if (hasExplicitFail) {
    return { ok: false, reason: "Email failed SPF/DKIM/DMARC authentication" };
  }

  return { ok: true };
}

export function getVerificationExpiration(hours = 24): string {
  return new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
}

export async function sendVerificationEmail(
  env: WorkerEnv,
  recipientEmail: string,
  verificationToken: string,
  postTitle: string,
  baseUrl: string,
): Promise<{ sent: boolean; error?: string }> {
  const verificationUrl = `${baseUrl}/verify-email?token=${encodeURIComponent(verificationToken)}`;
  const safeTitle = escapeHtml(postTitle);
  const safeUrl = escapeHtml(verificationUrl);
  const subject = `Verify your blog post: ${postTitle}`;

  const html = `<!DOCTYPE html>
<html lang="en">
<body style="font-family: system-ui, -apple-system, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; color: #1c1b18;">
  <h2>Verify Your Blog Post</h2>
  <p>We received an email submission titled <strong>${safeTitle}</strong> from your address.</p>
  <p>Click the button below within 24 hours to publish this post:</p>
  <p style="margin: 28px 0;">
    <a href="${safeUrl}" style="background: #1d4ed8; color: #ffffff; padding: 12px 24px; text-decoration: none; border-radius: 6px; display: inline-block; font-weight: 600;">
      Verify and Publish Post
    </a>
  </p>
  <p style="font-size: 14px; color: #57534e;">Or open this link: <a href="${safeUrl}">${safeUrl}</a></p>
  <hr style="margin: 24px 0; border: none; border-top: 1px solid #dfd9ce;">
  <p style="font-size: 12px; color: #57534e;">If you did not send this email, you can safely ignore it. The draft expires automatically in 24 hours.</p>
</body>
</html>`;

  const text = `Verify Your Blog Post

We received a blog post submission titled "${postTitle}" from your email address.

Visit this link within 24 hours to verify and publish:
${verificationUrl}

If you did not send this email, ignore it. Nothing will be published.`;

  if (!env.EMAIL) {
    logInfo("verification_email_skipped_no_binding", {
      recipientEmail,
      postTitle,
      reason: "EMAIL send_email binding not yet configured",
    });
    return { sent: false, error: "EMAIL binding not configured" };
  }

  try {
    const fromDomain = new URL(baseUrl).hostname;
    const from = env.FROM_EMAIL || `blog@${fromDomain}`;
    await env.EMAIL.send({
      from,
      to: recipientEmail,
      subject,
      html,
      text,
    });
    logInfo("verification_email_sent", { recipientEmail, postTitle });
    return { sent: true };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    logError("verification_email_failed", error, { recipientEmail, postTitle });
    return { sent: false, error: msg };
  }
}

/**
 * Cloudflare Email Routing `email()` handler.
 * Parses raw MIME email, checks allowlist & auth headers, uploads attachments to R2,
 * sanitizes HTML, creates a 24-hour draft, and sends a verification email.
 */
export async function handleInboundEmail(
  message: ForwardableEmailMessage,
  env: WorkerEnv,
  ctx: ExecutionContext,
): Promise<void> {
  const startTime = Date.now();

  try {
    // Buffer single-use ReadableStream immediately
    const rawBuffer = await new Response(message.raw).arrayBuffer();
    const parsed = parseRawEmail(rawBuffer);

    const envelopeFrom = message.from || "";
    const headerFrom = parsed.from.address || "";
    const senderAllowed =
      isEmailAllowed(envelopeFrom, env) ||
      (Boolean(headerFrom) && isEmailAllowed(headerFrom, env));

    if (!senderAllowed) {
      logError("email_rejected_allowlist", new Error("Sender not in ALLOWED_EMAIL_ADDRESSES"), {
        envelopeFrom,
        headerFrom,
      });
      message.setReject("Sender address is not authorized to publish to this blog");
      return;
    }

    const authCheck = hasAcceptableEmailAuth(message.headers);
    if (!authCheck.ok) {
      logError("email_rejected_auth", new Error(authCheck.reason || "Auth failure"), {
        envelopeFrom,
      });
      message.setReject(authCheck.reason || "Email authentication failed");
      return;
    }

    ctx.waitUntil(cleanupExpiredDrafts(env.DB));

    const title = (parsed.subject || message.headers.get("subject") || "").trim();
    if (!title) {
      message.setReject("Email subject is required as the post title");
      return;
    }

    const rawBody = parsed.html || parsed.text || "";
    if (!rawBody.trim()) {
      message.setReject("Email body is empty");
      return;
    }

    let htmlContent: string;
    if (parsed.html && isHTML(parsed.html)) {
      htmlContent = sanitizeHtml(parsed.html);
    } else {
      htmlContent = sanitizeHtml(textToHTML(parsed.text || rawBody));
    }

    const authorEmail = isEmailAllowed(headerFrom, env)
      ? extractEmailAddress(headerFrom)
      : extractEmailAddress(envelopeFrom);
    const authorName = parsed.from.name || extractAuthorName(authorEmail);

    const baseSlug = slugify(title);
    const slug = await generateUniqueSlug(env.DB, baseSlug);

    if (parsed.attachments.length > 0) {
      const processedImages = await processEmailAttachments(env, parsed.attachments, authorEmail, slug);
      if (processedImages.length > 0) {
        htmlContent = sanitizeHtml(replaceImageReferencesInContent(htmlContent, processedImages));
      }
    }

    const verificationToken = generateSecureHex(32);
    const expiresAt = getVerificationExpiration(24);

    const draft = await createDraftPost(env.DB, {
      title,
      slug,
      content: htmlContent,
      content_type: "html",
      author_email: authorEmail,
      author_name: authorName,
      verification_token: verificationToken,
      expires_at: expiresAt,
    });

    await createEmailVerification(env.DB, authorEmail, verificationToken, draft.id, expiresAt);

    const baseUrl = resolveCanonicalBaseUrl(env);
    await sendVerificationEmail(env, authorEmail, verificationToken, title, baseUrl);

    logInfo("inbound_email_processed", {
      draftId: draft.id,
      slug: draft.slug,
      attachments: parsed.attachments.length,
      durationMs: Date.now() - startTime,
    });
  } catch (error) {
    logError("inbound_email_failed", error, {
      from: message.from,
      to: message.to,
      durationMs: Date.now() - startTime,
    });
    throw error;
  }
}
