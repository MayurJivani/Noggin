-- Noggin schema.
--
--   psql "$DATABASE_URL" -f server/schema.sql
--
-- Safe to re-run: everything is IF NOT EXISTS.
--
-- Boards and rooms keep the interesting parts in jsonb rather than shredding a
-- board into category and clue tables. A board is always read and written whole
-- — it is one document that one host edits — so normalising it would buy joins
-- nobody performs and cost a migration every time a clue grows a field. The
-- columns alongside `data` exist only so the pickers can list and sort without
-- parsing every document.

-- Host accounts. Players never have one: asking a room full of people to sign
-- up before pressing a buzzer would ruin the thing this is for.
CREATE TABLE IF NOT EXISTS noggin_users (
  id            text PRIMARY KEY,
  email         text        NOT NULL UNIQUE,
  name          text        NOT NULL DEFAULT '',
  password_hash text        NOT NULL,
  -- The way back into an account without an SMTP server. Hashed like a
  -- password, because it is worth exactly as much as one. Nullable: accounts
  -- made before this existed have none until `scripts/recovery-code.js` runs.
  recovery_hash text,
  created_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE noggin_users ADD COLUMN IF NOT EXISTS recovery_hash text;

-- Sign in with Futile Club: the Club account id (JWT `sub`). Accounts made
-- through Club have no password until a reset link sets one.
ALTER TABLE noggin_users ADD COLUMN IF NOT EXISTS club_sub text UNIQUE;
ALTER TABLE noggin_users ALTER COLUMN password_hash DROP NOT NULL;

-- Only the SHA-256 of each token is stored, so a leaked table does not hand
-- over live sessions.
CREATE TABLE IF NOT EXISTS noggin_sessions (
  token_hash text        PRIMARY KEY,
  user_id    text        NOT NULL REFERENCES noggin_users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Password reset and sign-in links sent by email. Only the SHA-256 is kept,
-- and a row is spent once used_at is set.
CREATE TABLE IF NOT EXISTS noggin_email_tokens (
  id         bigserial   PRIMARY KEY,
  user_id    text        NOT NULL REFERENCES noggin_users(id) ON DELETE CASCADE,
  kind       text        NOT NULL CHECK (kind IN ('reset', 'magic')),
  token_hash text        NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS noggin_email_tokens_user_idx ON noggin_email_tokens (user_id, kind);

CREATE INDEX IF NOT EXISTS noggin_sessions_user_idx    ON noggin_sessions (user_id);
CREATE INDEX IF NOT EXISTS noggin_sessions_expires_idx ON noggin_sessions (expires_at);

CREATE TABLE IF NOT EXISTS noggin_boards (
  id          text PRIMARY KEY,
  owner_id    text        REFERENCES noggin_users(id) ON DELETE CASCADE,
  title       text        NOT NULL DEFAULT 'Untitled Game',
  data        jsonb       NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS noggin_boards_updated_at_idx ON noggin_boards (updated_at DESC);
CREATE INDEX IF NOT EXISTS noggin_boards_owner_idx      ON noggin_boards (owner_id);

-- A saved room is a game paused mid-flight: the board as it stood, who was
-- playing, what they had scored, and which tiles were already spent. Buzzer and
-- timer state is deliberately not stored — a game resumes at rest, never with a
-- countdown that expired three days ago.
CREATE TABLE IF NOT EXISTS noggin_rooms (
  code        text PRIMARY KEY,
  owner_id    text        REFERENCES noggin_users(id) ON DELETE CASCADE,
  title       text        NOT NULL DEFAULT 'Untitled Game',
  phase       text        NOT NULL DEFAULT 'lobby',
  round_index integer     NOT NULL DEFAULT 0,
  players     integer     NOT NULL DEFAULT 0,
  data        jsonb       NOT NULL,
  saved_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS noggin_rooms_saved_at_idx ON noggin_rooms (saved_at DESC);
CREATE INDEX IF NOT EXISTS noggin_rooms_owner_idx    ON noggin_rooms (owner_id);

-- Upgrading a database created before accounts existed.
ALTER TABLE noggin_boards ADD COLUMN IF NOT EXISTS owner_id text REFERENCES noggin_users(id) ON DELETE CASCADE;
ALTER TABLE noggin_rooms  ADD COLUMN IF NOT EXISTS owner_id text REFERENCES noggin_users(id) ON DELETE CASCADE;

-- Finished games, kept after the room they came from is freed.
--
-- Written once when a game ends and never updated, which is why there is no
-- saved_at to bump: `ended_at` is the only time that matters and it is the
-- thing you sort by. The room's code is not the key — a code is reused the
-- next time somebody opens a game — so the id carries the time as well.
CREATE TABLE IF NOT EXISTS noggin_results (
  id       text PRIMARY KEY,
  owner_id text        REFERENCES noggin_users(id) ON DELETE CASCADE,
  code     text        NOT NULL,
  title    text        NOT NULL DEFAULT 'Untitled Game',
  winner   text,
  data     jsonb       NOT NULL,
  ended_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS noggin_results_ended_idx ON noggin_results (ended_at DESC);
CREATE INDEX IF NOT EXISTS noggin_results_owner_idx ON noggin_results (owner_id);

-- Clues kept for reuse across boards.
--
-- A source, not a dependency: a board takes a *copy* when it pulls one in, and
-- the two have nothing to do with each other afterwards. Boards are
-- self-contained documents everywhere else here — duplicate deep-copies, export
-- is one file, a room snapshots the whole thing — and results now reference the
-- clues that were played. Referencing would mean editing a bank clue silently
-- rewrote a board somebody already ran.
CREATE TABLE IF NOT EXISTS noggin_clues (
  id       text PRIMARY KEY,
  owner_id text        REFERENCES noggin_users(id) ON DELETE CASCADE,
  category text        NOT NULL DEFAULT '',
  prompt   text        NOT NULL DEFAULT '',
  answer   text        NOT NULL DEFAULT '',
  data     jsonb       NOT NULL,
  saved_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS noggin_clues_owner_idx ON noggin_clues (owner_id, saved_at DESC);

-- ── Community Boards and the Question Pool ──────────────────────────────────
-- See COMMUNITY.md. Publication lives in columns beside the board, never in
-- `data`: the builder rewrites `data` on every keystroke, and a board must not
-- become public, or stop being public, because of an autosave.

-- Private unless the owner publishes. `public_id` is random and only exists
-- while the board is public; unpublishing clears it, so an old link dies.
ALTER TABLE noggin_boards ADD COLUMN IF NOT EXISTS visibility text NOT NULL DEFAULT 'private'
  CHECK (visibility IN ('private', 'public'));
ALTER TABLE noggin_boards ADD COLUMN IF NOT EXISTS public_id text UNIQUE;
ALTER TABLE noggin_boards ADD COLUMN IF NOT EXISTS published_at timestamptz;
ALTER TABLE noggin_boards ADD COLUMN IF NOT EXISTS public_updated_at timestamptz;
-- What the public sees: a snapshot taken when the owner publishes or presses
-- Update, so a half-typed clue in the builder never goes out on autosave.
ALTER TABLE noggin_boards ADD COLUMN IF NOT EXISTS public_data jsonb;
-- description, credit, eventType, tags, categoryMap (see cleanPublishMeta)
ALTER TABLE noggin_boards ADD COLUMN IF NOT EXISTS public_meta jsonb NOT NULL DEFAULT '{}';
-- A moderator can take a public board down without touching its owner's copy.
ALTER TABLE noggin_boards ADD COLUMN IF NOT EXISTS mod_status text NOT NULL DEFAULT 'published'
  CHECK (mod_status IN ('published', 'flagged', 'archived'));
ALTER TABLE noggin_boards ADD COLUMN IF NOT EXISTS play_count integer NOT NULL DEFAULT 0;
-- Derived on every sync, so the directory can filter without opening documents.
ALTER TABLE noggin_boards ADD COLUMN IF NOT EXISTS pub_categories text[] NOT NULL DEFAULT '{}';
ALTER TABLE noggin_boards ADD COLUMN IF NOT EXISTS pub_questions integer NOT NULL DEFAULT 0;
ALTER TABLE noggin_boards ADD COLUMN IF NOT EXISTS pub_difficulty smallint;
ALTER TABLE noggin_boards ADD COLUMN IF NOT EXISTS pub_stats jsonb NOT NULL DEFAULT '{}';
ALTER TABLE noggin_boards ADD COLUMN IF NOT EXISTS pub_text text NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS noggin_boards_public_idx ON noggin_boards (published_at DESC) WHERE visibility = 'public';
CREATE INDEX IF NOT EXISTS noggin_boards_pub_search_idx ON noggin_boards USING gin (to_tsvector('simple', pub_text)) WHERE visibility = 'public';

-- One row per question. A board keeps its own copy of every clue; this is the
-- library those copies come from and contribute to.
CREATE TABLE IF NOT EXISTS noggin_questions (
  id             text PRIMARY KEY,
  prompt         text        NOT NULL,
  answer         text        NOT NULL,
  alt_answers    text[]      NOT NULL DEFAULT '{}',
  explanation    text        NOT NULL DEFAULT '',
  category       text        NOT NULL,
  difficulty     smallint    NOT NULL DEFAULT 2 CHECK (difficulty BETWEEN 1 AND 3),
  tags           text[]      NOT NULL DEFAULT '{}',
  collections    text[]      NOT NULL DEFAULT '{}',
  origin         text        NOT NULL CHECK (origin IN ('community', 'discovered')),
  status         text        NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'published', 'flagged', 'rejected', 'archived')),
  -- verified: a moderator checked it. sourced: machine-checked against its
  -- cited source. community: from a published board, unchecked.
  verification   text        NOT NULL DEFAULT 'unverified'
                   CHECK (verification IN ('verified', 'sourced', 'community', 'unverified')),
  -- [{ title, url, license, retrievedAt }]
  sources        jsonb       NOT NULL DEFAULT '[]',
  norm_prompt    text        NOT NULL,
  norm_answer    text        NOT NULL,
  search_text    text        NOT NULL DEFAULT '',
  -- A moderator hint, never an automatic merge.
  similar_to     text,
  contributor_id text        REFERENCES noggin_users(id) ON DELETE SET NULL,
  first_board_id text,
  discovery_key  text UNIQUE,
  uses           integer     NOT NULL DEFAULT 0,
  plays          integer     NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (norm_prompt, norm_answer)
);

CREATE INDEX IF NOT EXISTS noggin_questions_status_idx   ON noggin_questions (status, created_at DESC);
CREATE INDEX IF NOT EXISTS noggin_questions_category_idx ON noggin_questions (category, difficulty) WHERE status = 'published';
CREATE INDEX IF NOT EXISTS noggin_questions_uses_idx     ON noggin_questions (uses DESC) WHERE status = 'published';
CREATE INDEX IF NOT EXISTS noggin_questions_answer_idx   ON noggin_questions (norm_answer);
CREATE INDEX IF NOT EXISTS noggin_questions_search_idx   ON noggin_questions USING gin (to_tsvector('simple', search_text));
CREATE INDEX IF NOT EXISTS noggin_questions_coll_idx     ON noggin_questions USING gin (collections);

-- Which public boards use which question. A row exists only while the board is
-- publicly visible, so counting rows is the usage number.
CREATE TABLE IF NOT EXISTS noggin_question_usage (
  question_id text        NOT NULL REFERENCES noggin_questions(id) ON DELETE CASCADE,
  board_id    text        NOT NULL REFERENCES noggin_boards(id) ON DELETE CASCADE,
  clue_id     text        NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (question_id, board_id)
);
CREATE INDEX IF NOT EXISTS noggin_question_usage_board_idx ON noggin_question_usage (board_id);

-- Bookmarks and likes on public boards. Signed-in hosts only.
CREATE TABLE IF NOT EXISTS noggin_board_marks (
  user_id    text        NOT NULL REFERENCES noggin_users(id) ON DELETE CASCADE,
  board_id   text        NOT NULL REFERENCES noggin_boards(id) ON DELETE CASCADE,
  kind       text        NOT NULL CHECK (kind IN ('save', 'like')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, board_id, kind)
);
CREATE INDEX IF NOT EXISTS noggin_board_marks_board_idx ON noggin_board_marks (board_id, kind);

-- When a public board or a pool question was played. Only a target and a time:
-- no room, no players. Swept after 180 days.
CREATE TABLE IF NOT EXISTS noggin_play_events (
  id        bigserial   PRIMARY KEY,
  kind      text        NOT NULL CHECK (kind IN ('board', 'question')),
  target_id text        NOT NULL,
  at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS noggin_play_events_idx ON noggin_play_events (kind, at DESC, target_id);

CREATE TABLE IF NOT EXISTS noggin_reports (
  id          bigserial   PRIMARY KEY,
  target_kind text        NOT NULL CHECK (target_kind IN ('question', 'board')),
  target_id   text        NOT NULL,
  reason      text        NOT NULL,
  note        text        NOT NULL DEFAULT '',
  -- Null for a visitor. No address or other identifier is kept for them.
  reporter_id text        REFERENCES noggin_users(id) ON DELETE SET NULL,
  status      text        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by text        REFERENCES noggin_users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS noggin_reports_open_idx ON noggin_reports (status, created_at DESC);
CREATE INDEX IF NOT EXISTS noggin_reports_target_idx ON noggin_reports (target_kind, target_id);

-- Every moderation decision, kept.
CREATE TABLE IF NOT EXISTS noggin_moderation_log (
  id          bigserial   PRIMARY KEY,
  target_kind text        NOT NULL,
  target_id   text        NOT NULL,
  action      text        NOT NULL,
  from_status text,
  to_status   text,
  actor_id    text        REFERENCES noggin_users(id) ON DELETE SET NULL,
  note        text        NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS noggin_moderation_log_target_idx ON noggin_moderation_log (target_kind, target_id, created_at DESC);

CREATE TABLE IF NOT EXISTS noggin_discovery_runs (
  id          bigserial   PRIMARY KEY,
  trigger     text        NOT NULL DEFAULT 'schedule',
  status      text        NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'failed')),
  found       integer     NOT NULL DEFAULT 0,
  added       integer     NOT NULL DEFAULT 0,
  duplicates  integer     NOT NULL DEFAULT 0,
  rejected    integer     NOT NULL DEFAULT 0,
  errors      jsonb       NOT NULL DEFAULT '[]',
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
