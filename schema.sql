-- 공부 체크 D1 데이터베이스 구조
CREATE TABLE IF NOT EXISTS plan (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  days TEXT NOT NULL,            -- {"2027-01-04": [{id, s, t}], ...}
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS checks (
  date TEXT NOT NULL,
  task_id TEXT NOT NULL,
  checked_at INTEGER NOT NULL,
  PRIMARY KEY (date, task_id)
);

CREATE TABLE IF NOT EXISTS requests (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,            -- initial | change
  days TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,          -- pending | approved | rejected | cancelled
  created_at INTEGER NOT NULL,
  decided_at INTEGER
);
CREATE INDEX IF NOT EXISTS requests_created ON requests (created_at DESC);

-- 부모님 비밀번호 (한 번만 만들 수 있음)
CREATE TABLE IF NOT EXISTS parent (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  salt TEXT NOT NULL,
  hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- 부모님 로그인 세션 (토큰은 해시로만 저장)
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

-- 비밀번호 틀린 기록 (무차별 대입 막기)
CREATE TABLE IF NOT EXISTS login_fails (
  ip TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS login_fails_at ON login_fails (at);
