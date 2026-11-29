-- Webmentions table for W3C Webmention receiver and Admin Studio moderation

CREATE TABLE IF NOT EXISTS webmentions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_url TEXT NOT NULL,
  target_url TEXT NOT NULL,
  post_slug TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  author_name TEXT,
  excerpt TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  verified_at TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_webmentions_source_target ON webmentions(source_url, target_url);
CREATE INDEX IF NOT EXISTS idx_webmentions_post_slug_status ON webmentions(post_slug, status);
CREATE INDEX IF NOT EXISTS idx_webmentions_status_created ON webmentions(status, created_at DESC);
