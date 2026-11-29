export interface SendEmailMessage {
  from: string | { email: string; name?: string };
  to: string | string[];
  subject: string;
  html?: string;
  text?: string;
  replyTo?: string;
  headers?: Record<string, string>;
}

export interface SendEmailBinding {
  send(message: SendEmailMessage): Promise<unknown>;
}

export interface WorkerEnv {
  DB: D1Database;
  IMAGES_BUCKET: R2Bucket;
  ASSETS?: Fetcher;
  EMAIL?: SendEmailBinding;

  // Migrated secrets (set via `wrangler secret bulk`)
  ADMIN_PASSWORD?: string;
  UPLOAD_PASSWORD?: string;
  ATPROTO_HANDLE?: string;
  ATPROTO_PASSWORD?: string;
  ACTIVITYPUB_PRIVATE_KEY?: string;
  ACTIVITYPUB_PUBLIC_KEY?: string;
  BASE_URL?: string;
  ALLOWED_EMAIL_ADDRESSES?: string;
  ACTIVITYPUB_DOMAIN?: string;

  // Optional operational configuration
  WEBSUB_HUB_URL?: string;
  SESSION_SECRET?: string;
  FROM_EMAIL?: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  ATPROTO_DID?: string;
  AUDIO_FEED_WEBHOOK_URL?: string;
  AUDIO_FEED_WEBHOOK_SECRET?: string;
}

export interface BlogPost {
  id: number;
  title: string;
  slug: string;
  content: string;
  content_type: "html" | "text";
  author_email: string;
  author_name: string | null;
  published_at: string;
  created_at: string;
  updated_at: string;
}

export interface CreatePostData {
  title: string;
  slug: string;
  content: string;
  content_type: "html" | "text";
  author_email: string;
  author_name?: string | null;
}

export interface DraftPost {
  id: number;
  title: string;
  slug: string;
  content: string;
  content_type: "html" | "text";
  author_email: string;
  author_name: string | null;
  verification_token: string;
  expires_at: string;
  created_at: string;
}

export interface CreateDraftPostData {
  title: string;
  slug: string;
  content: string;
  content_type: "html" | "text";
  author_email: string;
  author_name?: string | null;
  verification_token: string;
  expires_at: string;
}

export interface EmailVerification {
  id: number;
  email: string;
  token: string;
  draft_post_id: number;
  expires_at: string;
  verified_at: string | null;
  created_at: string;
}

export interface BlogImage {
  id: number;
  filename: string;
  original_filename: string;
  mime_type: string;
  file_size: number;
  width: number | null;
  height: number | null;
  alt_text: string | null;
  post_slug: string | null;
  uploaded_by_email: string;
  blob_key: string;
  created_at: string;
}

export interface CreateImageData {
  filename: string;
  original_filename: string;
  mime_type: string;
  file_size: number;
  width?: number | null;
  height?: number | null;
  alt_text?: string | null;
  post_slug?: string | null;
  uploaded_by_email: string;
  blob_key: string;
}

export interface ActivityPubFollower {
  id: number;
  actor_id: string;
  actor_username: string | null;
  actor_display_name: string | null;
  actor_domain: string | null;
  actor_inbox: string | null;
  actor_shared_inbox: string | null;
  actor_icon_url: string | null;
  followed_at: string;
  last_activity_at: string | null;
  is_active: number;
}

export interface ActivityPubActivityRow {
  id: number;
  activity_id: string;
  activity_type: string;
  actor_id: string;
  object_id: string | null;
  object_type: string | null;
  post_slug: string | null;
  activity_data: string | null;
  received_at: string;
  processed_at: string | null;
}

export interface WebSubSubscription {
  id: number;
  callback_url: string;
  topic_url: string;
  lease_seconds: number | null;
  secret: string | null;
  verified_at: string | null;
  expires_at: string | null;
  created_at: string;
}

export interface BlogConfigRow {
  id: number;
  config_key: string;
  config_value: string | null;
  config_type: "string" | "text" | "number" | "boolean";
  description: string | null;
  updated_at: string;
  updated_by: string | null;
}

export interface BlogConfig {
  blog_title: string;
  blog_description: string;
  blog_tagline: string;
  blog_footer_text: string;
  blog_icon: string;
  author_name: string;
  mastodon_handle: string;
  mastodon_url: string;
  twitter_handle: string;
  github_url: string;
  custom_css: string;
  show_fork_link: boolean;
  enable_comments: boolean;
  posts_per_page: number;
}

export interface SyndicationLog {
  id: number;
  post_slug: string;
  service: string;
  target: string | null;
  status: string;
  detail: string | null;
  created_at: string;
}

export type WebmentionStatus = "pending" | "approved" | "rejected";

export interface Webmention {
  id: number;
  source_url: string;
  target_url: string;
  post_slug: string;
  status: WebmentionStatus;
  author_name: string | null;
  excerpt: string | null;
  created_at: string;
  verified_at: string | null;
}

export interface ArchiveBucket {
  year: string;
  month: string;
  count: number;
}

export interface ParsedEmailAddress {
  name: string | null;
  address: string;
  raw: string;
}

export interface ParsedAttachment {
  filename: string;
  contentType: string;
  content: Uint8Array;
  size: number;
  contentId?: string;
  disposition: "inline" | "attachment";
}

export interface ParsedEmail {
  from: ParsedEmailAddress;
  to: ParsedEmailAddress[];
  subject: string;
  date?: string;
  messageId?: string;
  inReplyTo?: string;
  text?: string;
  html?: string;
  headers: Record<string, string>;
  attachments: ParsedAttachment[];
}
