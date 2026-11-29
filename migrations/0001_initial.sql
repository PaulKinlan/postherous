-- Initial D1 schema for Postherous (preserving all 8 legacy Val Town tables + syndication logs)

CREATE TABLE IF NOT EXISTS blog_posts_v1 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  content TEXT NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'html',
  author_email TEXT NOT NULL,
  author_name TEXT,
  published_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS draft_posts_v1 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  content TEXT NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'html',
  author_email TEXT NOT NULL,
  author_name TEXT,
  verification_token TEXT UNIQUE NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS email_verifications_v1 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL,
  token TEXT UNIQUE NOT NULL,
  draft_post_id INTEGER NOT NULL,
  expires_at TEXT NOT NULL,
  verified_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (draft_post_id) REFERENCES draft_posts_v1(id)
);

CREATE TABLE IF NOT EXISTS websub_subscriptions_v1 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  callback_url TEXT UNIQUE NOT NULL,
  topic_url TEXT NOT NULL,
  lease_seconds INTEGER,
  secret TEXT,
  verified_at TEXT,
  expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS activitypub_followers_v1 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id TEXT UNIQUE NOT NULL,
  actor_username TEXT,
  actor_display_name TEXT,
  actor_domain TEXT,
  actor_inbox TEXT,
  actor_shared_inbox TEXT,
  actor_icon_url TEXT,
  followed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_activity_at TEXT,
  is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS activitypub_activities_v1 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  activity_id TEXT UNIQUE NOT NULL,
  activity_type TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  object_id TEXT,
  object_type TEXT,
  post_slug TEXT,
  activity_data TEXT,
  received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  processed_at TEXT
);

CREATE TABLE IF NOT EXISTS blog_images_v1 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  filename TEXT UNIQUE NOT NULL,
  original_filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_size INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  alt_text TEXT,
  post_slug TEXT,
  uploaded_by_email TEXT NOT NULL,
  blob_key TEXT UNIQUE NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (post_slug) REFERENCES blog_posts_v1(slug)
);

CREATE TABLE IF NOT EXISTS blog_config_v1 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  config_key TEXT UNIQUE NOT NULL,
  config_value TEXT,
  config_type TEXT NOT NULL DEFAULT 'string',
  description TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by TEXT
);

CREATE TABLE IF NOT EXISTS syndication_logs_v1 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_slug TEXT NOT NULL,
  service TEXT NOT NULL,
  target TEXT,
  status TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_posts_slug ON blog_posts_v1(slug);
CREATE INDEX IF NOT EXISTS idx_posts_published ON blog_posts_v1(published_at DESC);
CREATE INDEX IF NOT EXISTS idx_draft_posts_token ON draft_posts_v1(verification_token);
CREATE INDEX IF NOT EXISTS idx_draft_posts_expires ON draft_posts_v1(expires_at);
CREATE INDEX IF NOT EXISTS idx_email_verifications_token ON email_verifications_v1(token);
CREATE INDEX IF NOT EXISTS idx_email_verifications_email ON email_verifications_v1(email);
CREATE INDEX IF NOT EXISTS idx_email_verifications_expires ON email_verifications_v1(expires_at);
CREATE INDEX IF NOT EXISTS idx_followers_actor_id ON activitypub_followers_v1(actor_id);
CREATE INDEX IF NOT EXISTS idx_followers_followed_at ON activitypub_followers_v1(followed_at DESC);
CREATE INDEX IF NOT EXISTS idx_activities_activity_id ON activitypub_activities_v1(activity_id);
CREATE INDEX IF NOT EXISTS idx_activities_post_slug ON activitypub_activities_v1(post_slug);
CREATE INDEX IF NOT EXISTS idx_activities_type ON activitypub_activities_v1(activity_type);
CREATE INDEX IF NOT EXISTS idx_images_filename ON blog_images_v1(filename);
CREATE INDEX IF NOT EXISTS idx_images_post_slug ON blog_images_v1(post_slug);
CREATE INDEX IF NOT EXISTS idx_images_uploaded_by ON blog_images_v1(uploaded_by_email);
CREATE INDEX IF NOT EXISTS idx_images_blob_key ON blog_images_v1(blob_key);
CREATE INDEX IF NOT EXISTS idx_config_key ON blog_config_v1(config_key);
CREATE INDEX IF NOT EXISTS idx_syndication_post_slug ON syndication_logs_v1(post_slug);
