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
  checked_by TEXT,               -- 체크한 부모님 아이디 (나중에 생긴 칸이라 서버가 없으면 붙인다)
  PRIMARY KEY (date, task_id)
);

CREATE TABLE IF NOT EXISTS requests (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,            -- initial | change
  days TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,          -- pending | approved | rejected | cancelled
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  decided_by TEXT                -- 승인·거절한 부모님 아이디
);
CREATE INDEX IF NOT EXISTS requests_created ON requests (created_at DESC);

-- 계정: 부모님 2개, 학생 1개까지 (각자 처음 들어갈 때 만든다)
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  login TEXT NOT NULL UNIQUE,    -- 아이디 (영문은 소문자로 바꿔서 비교)
  name TEXT NOT NULL,            -- 아이디 (적은 그대로. 체크한 사람으로 보인다)
  role TEXT NOT NULL,            -- parent | student
  salt TEXT NOT NULL,
  hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- 로그인 세션 (토큰은 해시로만 저장)
CREATE TABLE IF NOT EXISTS account_sessions (
  token_hash TEXT PRIMARY KEY,
  account_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

-- 비밀번호 틀린 기록 (무차별 대입 막기)
CREATE TABLE IF NOT EXISTS login_fails (
  ip TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS login_fails_at ON login_fails (at);

-- 오답 O/△/X 기록 (학생이 직접 남김. 부모님 체크·보상과는 따로)
-- 서버가 처음 쓸 때 자동으로 만들기도 한다 (functions/api/[[route]].js 의 OX_SCHEMA)
-- 학생이 추가한 책 (기본 책 수분감·뉴런·시냅스는 public/books.js)
CREATE TABLE IF NOT EXISTS ox_books (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  subjects TEXT NOT NULL,        -- ["algebra","stats"]
  sections TEXT NOT NULL,        -- ["A","B","C"]
  units TEXT NOT NULL,           -- {"algebra":[{"id":"u1","name":"다항식"}], ...}
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  times TEXT                     -- [[5,3,1],[10,5,5]] 구분마다 문제 타이머의 처음 설정 [한 문제(분), 더 하기(분), 몇 문제마다 답을 넣나]. 나중에 생긴 칸이라 서버가 없으면 붙인다
);

CREATE TABLE IF NOT EXISTS ox_steps (
  book TEXT NOT NULL,            -- 책id-과목id (예: sbg-algebra)
  unit TEXT NOT NULL,
  step INTEGER NOT NULL,         -- 구분 순서 1부터 (수분감: 1 = STEP 1, 2 = STEP 2)
  count INTEGER NOT NULL,        -- 문제 수
  start INTEGER NOT NULL,        -- 시작 번호
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (book, unit, step)
);

CREATE TABLE IF NOT EXISTS ox_marks (
  book TEXT NOT NULL,
  unit TEXT NOT NULL,
  step INTEGER NOT NULL,
  num INTEGER NOT NULL,          -- 문제 번호
  round INTEGER NOT NULL,        -- 0 = 처음 푼 결과, 1부터 = 다시 본 결과
  result TEXT NOT NULL,          -- O | T(△) | X
  date TEXT NOT NULL,            -- 푼 날 YYYY-MM-DD
  at INTEGER NOT NULL,
  ans TEXT,                      -- 내가 쓴 답 (정답 자동 채점으로 기록했을 때). 나중에 생긴 칸이라 서버가 없으면 붙인다
  PRIMARY KEY (book, unit, step, num, round)
);

-- 책 정답 (저장소가 공개라서 코드가 아니라 여기에만 둔다. 학생 로그인한 폰에서만 받을 수 있음)
-- 넣는 법: tools/answers.mjs
CREATE TABLE IF NOT EXISTS ox_answers (
  book TEXT NOT NULL,
  unit TEXT NOT NULL,
  step INTEGER NOT NULL,
  num INTEGER NOT NULL,
  kind TEXT NOT NULL,            -- c 객관식(1~5) | n 단답형
  answer TEXT NOT NULL,          -- 앞의 0을 뗀 숫자
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (book, unit, step, num)
);

-- 책마다 채점 방식 (없으면 auto)
CREATE TABLE IF NOT EXISTS ox_modes (
  book TEXT PRIMARY KEY,
  mode TEXT NOT NULL,            -- auto 정답이 있으면 내 답 넣어 채점 | ox ○✕만 찍기
  updated_at INTEGER NOT NULL
);

-- 문제별 코멘트 (학생 계정만 남김, 로그인한 계정에게만 보임)
CREATE TABLE IF NOT EXISTS ox_notes (
  id TEXT PRIMARY KEY,           -- 폰에서 만든 무작위 id (다시 보내도 한 번만 들어가게)
  book TEXT NOT NULL,
  unit TEXT NOT NULL,
  step INTEGER NOT NULL,
  num INTEGER NOT NULL,
  text TEXT NOT NULL,
  date TEXT NOT NULL,            -- 남긴 날 (KST)
  at INTEGER NOT NULL
);

