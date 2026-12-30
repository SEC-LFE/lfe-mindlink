-- LFE Mindlink metadata index
-- This mirrors the vault's real .md files; it is a cache/index, never the source of truth.
-- Source of truth is always the files on disk under /vault.

CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  path TEXT NOT NULL UNIQUE,        -- relative path from vault root, e.g. "AI/rag-pipelines.md"
  title TEXT NOT NULL,
  created_at TEXT NOT NULL,         -- ISO 8601
  updated_at TEXT NOT NULL,         -- ISO 8601
  status TEXT NOT NULL DEFAULT 'active',  -- 'active' | 'pending_approval' | 'discarded'
  embedding BLOB,                   -- Phase 2 linker upgrade: cached semantic vector
  content_hash TEXT,               -- sha1 of the file's raw content when last embedded
  grp TEXT NOT NULL DEFAULT 'public', -- link group (groups.md; "grp": GROUP is an SQL keyword)
  pinned INTEGER NOT NULL DEFAULT 0,  -- 1 = pinned (sorted first in lists)
  color TEXT                           -- CSS color string (null = no color)
);

CREATE TABLE IF NOT EXISTS tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS note_tags (
  note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (note_id, tag_id)
);

-- Directed edges: source links to target via [[wikilink]]
CREATE TABLE IF NOT EXISTS links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  target_note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  UNIQUE(source_note_id, target_note_id)
);

-- Pending AI-drafted files awaiting approval (Section 4.3 / 8.1 of the plan)
CREATE TABLE IF NOT EXISTS approval_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  proposed_path TEXT NOT NULL,
  proposed_title TEXT NOT NULL,
  proposed_content TEXT NOT NULL,       -- full draft markdown, including frontmatter
  proposed_tags TEXT,                   -- JSON array as text
  proposed_links TEXT,                  -- JSON array of target note paths, as text
  reason TEXT,                          -- the user request that triggered this draft
  created_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' -- 'pending' | 'approved' | 'edited' | 'discarded'
);

-- Version history: snapshots of note content taken before each modification
-- (issue #57). Capped at 100 rows per note by the Versions controller.
CREATE TABLE IF NOT EXISTS note_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  source TEXT NOT NULL,               -- 'manual' | 'ai-edit' | 'approve' | 'sync' | 'restore'
  created_at TEXT NOT NULL            -- ISO 8601
);

CREATE INDEX IF NOT EXISTS idx_notes_status ON notes(status);
CREATE INDEX IF NOT EXISTS idx_links_source ON links(source_note_id);
CREATE INDEX IF NOT EXISTS idx_links_target ON links(target_note_id);
CREATE INDEX IF NOT EXISTS idx_approval_status ON approval_queue(status);
CREATE INDEX IF NOT EXISTS idx_note_versions_note ON note_versions(note_id, id DESC);

-- Attachments (issue #53): files stored under .mindlink/assets/<encoded-note-path>/.
CREATE TABLE IF NOT EXISTS assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  rel_path TEXT NOT NULL UNIQUE,      -- relative to .mindlink/assets/
  mime_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at TEXT NOT NULL            -- ISO 8601
);
CREATE INDEX IF NOT EXISTS idx_assets_note ON assets(note_id);
