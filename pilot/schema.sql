CREATE TABLE IF NOT EXISTS app_settings (
    name TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    password TEXT,
    demo INTEGER NOT NULL DEFAULT 0 CHECK (demo IN (0, 1))
);
CREATE TABLE IF NOT EXISTS circles (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    utc_offset INTEGER NOT NULL,
    ended_at INTEGER
);
CREATE TABLE IF NOT EXISTS members (
    circle_id INTEGER NOT NULL REFERENCES circles(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    PRIMARY KEY (circle_id, user_id)
);
CREATE TABLE IF NOT EXISTS invitations (
    id INTEGER PRIMARY KEY,
    circle_id INTEGER NOT NULL REFERENCES circles(id),
    digest TEXT NOT NULL UNIQUE,
    expires INTEGER NOT NULL,
    remaining INTEGER NOT NULL CHECK (remaining >= 0),
    revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0, 1)),
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    digest TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires);

CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY,
    circle_id INTEGER NOT NULL REFERENCES circles(id),
    author_id INTEGER NOT NULL REFERENCES users(id),
    helper_id INTEGER REFERENCES users(id),
    request_key TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('draft','open','claimed','pending','revision','reopen','completed','cancelled','closed','removed')),
    title TEXT NOT NULL,
    outcome TEXT NOT NULL,
    criteria TEXT NOT NULL,
    category TEXT NOT NULL,
    minutes INTEGER CHECK (minutes IN (10, 15, 20)),
    private_link TEXT NOT NULL,
    deadline INTEGER,
    due INTEGER,
    pending_since INTEGER,
    revision_used INTEGER NOT NULL DEFAULT 0 CHECK (revision_used IN (0, 1)),
    revision_reason TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    publish_source TEXT NOT NULL CHECK (publish_source IN ('self','host','demo')),
    claim_source TEXT CHECK (claim_source IN ('self','host','demo')),
    in_event INTEGER NOT NULL DEFAULT 0 CHECK (in_event IN (0, 1)),
    host_minutes INTEGER NOT NULL DEFAULT 0 CHECK (host_minutes >= 0),
    UNIQUE (circle_id, author_id, request_key)
);
CREATE INDEX IF NOT EXISTS task_circle_state_due ON tasks(circle_id, state, deadline);
CREATE TABLE IF NOT EXISTS demo_bounties (
    task_id INTEGER PRIMARY KEY REFERENCES tasks(id),
    reward INTEGER NOT NULL CHECK (reward BETWEEN 1 AND 30)
);
CREATE TABLE IF NOT EXISTS deliveries (
    id INTEGER PRIMARY KEY,
    task_id INTEGER NOT NULL REFERENCES tasks(id),
    helper_id INTEGER NOT NULL REFERENCES users(id),
    body TEXT NOT NULL,
    link TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS delivery_task ON deliveries(task_id, id);
CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY,
    circle_id INTEGER NOT NULL REFERENCES circles(id),
    task_id INTEGER REFERENCES tasks(id),
    actor_id INTEGER REFERENCES users(id),
    kind TEXT NOT NULL,
    before_state TEXT,
    after_state TEXT,
    reason_code TEXT,
    occurred_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS one_task_completion ON events(task_id) WHERE kind = 'completed';
CREATE INDEX IF NOT EXISTS event_circle ON events(circle_id, id);
CREATE INDEX IF NOT EXISTS event_task_kind ON events(task_id, kind, actor_id);

CREATE TABLE IF NOT EXISTS reports (
    id INTEGER PRIMARY KEY,
    task_id INTEGER NOT NULL REFERENCES tasks(id),
    reporter_id INTEGER NOT NULL REFERENCES users(id),
    kind TEXT NOT NULL,
    note TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    resolved_at INTEGER,
    UNIQUE (task_id, reporter_id)
);
CREATE TABLE IF NOT EXISTS moderation_notes (
    event_id INTEGER PRIMARY KEY REFERENCES events(id),
    note TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS offers (
    circle_id INTEGER NOT NULL REFERENCES circles(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    category TEXT NOT NULL,
    direction TEXT NOT NULL,
    boundary TEXT NOT NULL,
    expires INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('active','paused','withdrawn')),
    request_key TEXT,
    PRIMARY KEY (circle_id, user_id)
);
CREATE TABLE IF NOT EXISTS thanks (
    task_id INTEGER PRIMARY KEY REFERENCES tasks(id),
    helper_id INTEGER NOT NULL REFERENCES users(id),
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    withdrawn_at INTEGER
);
