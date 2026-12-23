// 공부 체크 서버 API (Cloudflare Pages Functions + D1)
//
// 누구나:   GET  /api/state, POST /api/requests, POST /api/requests/:id/cancel
// 부모님만: POST /api/check, POST /api/requests/:id/decide, POST /api/account/delete
// 학생 쪽:  POST /api/ox (오답 O/△/X 기록), POST /api/ox/books (책 추가·고치기·지우기)
//           부모님 계정으로는 볼 수만 있음
// 학생 계정만: GET /api/ox/answers (책 정답)
// 계정:     POST /api/account/signup (부모님 2개·학생 1개까지), /api/account/login, /api/account/logout
//           로그인 토큰은 Authorization: Bearer 헤더로 온다

import { todayKST, applyRequest, newId } from '../../public/logic.js';
import { BOOK_ID_RE, bookInfo, RESULTS, MODES, MAX_COUNT, MAX_SECTIONS, SERIES_ID_RE, cleanSeries, isBuiltin, setCustomSeries, allSeries, ID_RE, ANS_RE, normAnswer, NOTE_ID_RE, NOTE_MAX, cleanNote } from '../../public/ox.js';

const MAX_BODY = 400_000;
const FAIL_LIMIT_PER_IP = 10;   // 한 시간에 (IP + 아이디)당 비밀번호 틀림 허용 횟수
const FAIL_LIMIT_PER_NAME = 30; // 한 시간에 한 아이디가 (여러 곳에서 합쳐) 틀릴 수 있는 횟수. 다른 아이디의 로그인은 막지 않는다
const PBKDF2_ITER = 20000;

// 테스트에서만 TEST_NOW로 시계를 고정할 수 있다 (실제 배포에는 설정 안 함)
const today = (env) => todayKST(env.TEST_NOW ? new Date(env.TEST_NOW) : new Date());

class HttpError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const fail = (status, code, message) => { throw new HttpError(status, code, message); };

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

// ---------- 암호 ----------

const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

function randomB64(n) {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return b64(a).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256(s) {
  return b64(await crypto.subtle.digest('SHA-256', enc.encode(s)));
}

async function hashPassword(password, saltB64) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: fromB64(saltB64), iterations: PBKDF2_ITER }, key, 256);
  return b64(bits);
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}

// ---------- 공통 ----------

async function readJson(request) {
  const len = Number(request.headers.get('content-length') || 0);
  if (len > MAX_BODY) fail(413, 'too_large', '내용이 너무 커요.');
  const text = await request.text();
  if (text.length > MAX_BODY) fail(413, 'too_large', '내용이 너무 커요.');
  try { return JSON.parse(text || '{}'); } catch { fail(400, 'bad_json', '잘못된 요청이에요.'); }
}

// ---------- 계정 (부모님 2명, 학생 1명) ----------

const ROLE_MAX = { parent: 2, student: 1 };
const bearer = (r) => (r.headers.get('authorization') || '').match(/^Bearer (.+)$/)?.[1] || null;

/** 아이디: 띄어쓰기 빼고 한글·영문·숫자·_- 1~12자. 영문 대소문자는 같은 것으로 본다 */
const cleanName = (s) => (typeof s === 'string' ? s.normalize('NFC').replace(/\s+/g, '') : '');
const NAME_RE = /^[\p{L}\p{N}_-]{1,12}$/u;
const loginKey = (name) => name.toLowerCase();

const meCache = new WeakMap();
/** 이 요청을 보낸 계정 { id, name, role } (로그인 안 했으면 null) */
function whoAmI(env, request) {
  if (!meCache.has(request)) {
    meCache.set(request, (async () => {
      const t = bearer(request);
      if (!t) return null;
      await ensureOx(env);
      return (await env.DB.prepare(
        'SELECT a.id, a.name, a.role FROM account_sessions s JOIN accounts a ON a.id = s.account_id WHERE s.token_hash = ?',
      ).bind(await sha256(t)).first()) || null;
    })());
  }
  return meCache.get(request);
}

const isParent = async (env, request) => (await whoAmI(env, request))?.role === 'parent';
const isStudent = async (env, request) => (await whoAmI(env, request))?.role === 'student';

async function requireParent(env, request) {
  if (!(await isParent(env, request))) fail(403, 'not_parent', '부모님만 할 수 있어요.');
}

async function loadPlan(env) {
  const row = await env.DB.prepare('SELECT days FROM plan WHERE id = 1').first();
  return row ? JSON.parse(row.days) : {};
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 학생이 보낸 진도표 데이터를 검사하고 정리 */
function cleanDays(days, { allowEmptyDays }) {
  if (!days || typeof days !== 'object' || Array.isArray(days)) fail(400, 'bad_days', '진도표 형식이 잘못됐어요.');
  const keys = Object.keys(days);
  if (keys.length === 0 || keys.length > 200) fail(400, 'bad_days', '날짜 수가 잘못됐어요.');
  const out = {};
  for (const d of keys) {
    if (!DATE_RE.test(d)) fail(400, 'bad_days', `날짜 형식이 잘못됐어요: ${d}`);
    const arr = days[d];
    if (!Array.isArray(arr) || arr.length > 60) fail(400, 'bad_days', `${d}의 할 일 형식이 잘못됐어요.`);
    if (!arr.length && !allowEmptyDays) fail(400, 'bad_days', `${d}에 할 일이 없어요.`);
    const seen = new Set();
    out[d] = arr.map((t) => {
      if (!t || typeof t.t !== 'string' || !t.t.trim()) fail(400, 'bad_days', `${d}에 빈 할 일이 있어요.`);
      let id = typeof t.id === 'string' && /^[a-z0-9]{1,20}$/.test(t.id) ? t.id : newId();
      while (seen.has(id)) id = newId();
      seen.add(id);
      return { id, s: typeof t.s === 'string' ? t.s.trim().slice(0, 30) : '', t: t.t.trim().slice(0, 200) };
    });
  }
  return out;
}

// ---------- 계정·오답 기록 표 (없으면 만든다: 이미 배포된 DB에 따로 손대지 않아도 되게) ----------

const OX_SCHEMA = [
  // 진도표·체크·요청·로그인 실패 기록 (schema.sql과 같은 구조. schema.sql을 안 돌린 새 DB에서도 500이 나지 않게)
  `CREATE TABLE IF NOT EXISTS plan (id INTEGER PRIMARY KEY CHECK (id = 1), days TEXT NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS checks (date TEXT NOT NULL, task_id TEXT NOT NULL, checked_at INTEGER NOT NULL, checked_by TEXT,
    PRIMARY KEY (date, task_id))`,
  `CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, kind TEXT NOT NULL, days TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL, created_at INTEGER NOT NULL, decided_at INTEGER, decided_by TEXT)`,
  `CREATE INDEX IF NOT EXISTS requests_created ON requests (created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS login_fails (ip TEXT NOT NULL, at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS login_fails_at ON login_fails (at)`,
  `CREATE TABLE IF NOT EXISTS ox_steps (book TEXT NOT NULL, unit TEXT NOT NULL, step INTEGER NOT NULL,
    count INTEGER NOT NULL, start INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (book, unit, step))`,
  `CREATE TABLE IF NOT EXISTS ox_marks (book TEXT NOT NULL, unit TEXT NOT NULL, step INTEGER NOT NULL,
    num INTEGER NOT NULL, round INTEGER NOT NULL, result TEXT NOT NULL, date TEXT NOT NULL, at INTEGER NOT NULL,
    PRIMARY KEY (book, unit, step, num, round))`,
  `CREATE TABLE IF NOT EXISTS ox_books (id TEXT PRIMARY KEY, name TEXT NOT NULL, subjects TEXT NOT NULL,
    sections TEXT NOT NULL, units TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS ox_answers (book TEXT NOT NULL, unit TEXT NOT NULL, step INTEGER NOT NULL,
    num INTEGER NOT NULL, kind TEXT NOT NULL, answer TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (book, unit, step, num))`,
  `CREATE TABLE IF NOT EXISTS ox_modes (book TEXT PRIMARY KEY, mode TEXT NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS ox_notes (id TEXT PRIMARY KEY, book TEXT NOT NULL, unit TEXT NOT NULL, step INTEGER NOT NULL,
    num INTEGER NOT NULL, text TEXT NOT NULL, date TEXT NOT NULL, at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS accounts (id INTEGER PRIMARY KEY AUTOINCREMENT, login TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    role TEXT NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS account_sessions (token_hash TEXT PRIMARY KEY, account_id INTEGER NOT NULL, created_at INTEGER NOT NULL)`,
];
// 나중에 생긴 칸: 없으면 붙인다 [표, 칸, 정의]
const ADD_COLUMNS = [
  ['ox_marks', 'ans', 'TEXT'],          // 내 답
  ['checks', 'checked_by', 'TEXT'],     // 체크한 부모님 아이디
  ['requests', 'decided_by', 'TEXT'],   // 승인·거절한 부모님 아이디
  ['ox_books', 'times', 'TEXT'],        // 구분마다 문제 타이머의 처음 설정
];
let oxReady = null;
function ensureOx(env) {
  oxReady ||= (async () => {
    await env.DB.batch(OX_SCHEMA.map((q) => env.DB.prepare(q)));
    for (const [table, col, def] of ADD_COLUMNS) {
      const cols = await env.DB.prepare(`PRAGMA table_info(${table})`).all();
      if (cols.results.some((c) => c.name === col)) continue;
      try { await env.DB.prepare(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`).run(); } catch (e) { if (!/duplicate/i.test(String(e))) throw e; }
    }
  })().catch((e) => { oxReady = null; throw e; });
  return oxReady;
}

// ---------- 처리 ----------

/**
 * 정답이 들어 있는 구분 목록. 정답표는 천 줄이 넘어서 10초마다 다시 세면 D1 무료 한도(하루에 읽는 줄 수)를 금방 다 쓴다.
 * 정답을 넣으면(tools/answers.mjs) 그 구분의 ox_steps.updated_at도 같이 바뀌니까, 그대로면 전에 센 것을 쓴다.
 */
let keyedCache = null;
async function keyedSteps(env, steps) {
  const mark = `${steps.length}:${steps.reduce((sum, r) => sum + r[5], 0)}`;
  if (keyedCache?.mark !== mark) {
    const rows = await env.DB.prepare('SELECT book, unit, step, COUNT(*) AS n, MAX(updated_at) AS v FROM ox_answers GROUP BY book, unit, step').raw();
    keyedCache = { mark, rows };
  }
  return keyedCache.rows;
}

async function getState(env, request) {
  await ensureOx(env);
  const me = await whoAmI(env, request);
  const student = me?.role === 'student';
  const [planRow, checkRows, accountRows, reqRows, oxSteps, oxMarks, oxBooks, oxModes, oxNotes] = await Promise.all([
    env.DB.prepare('SELECT days, updated_at FROM plan WHERE id = 1').first(),
    env.DB.prepare('SELECT date, task_id, checked_at, checked_by FROM checks').all(),
    env.DB.prepare('SELECT name, role, created_at FROM accounts ORDER BY created_at').all(),
    env.DB.prepare('SELECT * FROM requests ORDER BY created_at DESC LIMIT 60').all(),
    env.DB.prepare('SELECT book, unit, step, count, start, updated_at FROM ox_steps').raw(),
    // 내 답(ans)은 학생 로그인한 폰에만 보낸다 (맞힌 문제의 내 답 = 정답이라서)
    env.DB.prepare(`SELECT book, unit, step, num, round, result, date, at${student ? ', ans' : ''} FROM ox_marks`).raw(),
    loadBooks(env),
    env.DB.prepare('SELECT book, mode FROM ox_modes').raw(),
    // 문제별 코멘트는 로그인한 계정(학생·부모님)에게만 (주소만 아는 사람에게는 안 보이게)
    me ? env.DB.prepare('SELECT id, book, unit, step, num, text, date, at FROM ox_notes ORDER BY at').raw() : [],
  ]);
  const keyed = await keyedSteps(env, oxSteps); // 정답이 들어 있는 구분과 마지막으로 바뀐 때 (정답 자체는 아님)
  const checks = {};
  const checkedBy = {};
  for (const r of checkRows.results) {
    (checks[r.date] ||= {})[r.task_id] = r.checked_at;
    if (r.checked_by) (checkedBy[r.date] ||= {})[r.task_id] = r.checked_by;
  }
  return json({
    plan: planRow ? JSON.parse(planRow.days) : {},
    planUpdatedAt: planRow ? planRow.updated_at : null,
    checks,
    checkedBy,
    accounts: accountRows.results.map((r) => ({ name: r.name, role: r.role, createdAt: r.created_at })),
    me: me ? { name: me.name, role: me.role } : null,
    requests: reqRows.results.map((r) => ({
      id: r.id, kind: r.kind, days: JSON.parse(r.days), note: r.note, status: r.status,
      createdAt: r.created_at, decidedAt: r.decided_at, decidedBy: r.decided_by || null,
    })),
    ox: {
      books: oxBooks, steps: oxSteps.map((r) => r.slice(0, 5)), marks: oxMarks, modes: oxModes, notes: oxNotes,
      keyed: keyed.map(([b, u, s, n]) => [b, u, s, n]),
      answersVersion: keyed.reduce((m, r) => Math.max(m, r[4] || 0), 0),
    },
    isParent: me?.role === 'parent',
    isStudent: student,
    today: today(env),
  });
}

async function issueSession(env, accountId) {
  const token = randomB64(32);
  await env.DB.prepare('INSERT INTO account_sessions (token_hash, account_id, created_at) VALUES (?, ?, ?)')
    .bind(await sha256(token), accountId, Date.now()).run();
  return token;
}

function checkPasswordShape(pw) {
  if (typeof pw !== 'string' || pw.length < 6 || pw.length > 100) fail(400, 'weak_password', '비밀번호는 6자 이상이어야 해요.');
}

/** 계정 만들기: 부모님은 2개, 학생은 1개까지. 만들면 바로 로그인된다 */
async function signup(env, request) {
  await ensureOx(env);
  const { name: rawName, role, password } = await readJson(request);
  if (!ROLE_MAX[role]) fail(400, 'bad_role', '부모님인지 학생인지 골라 주세요.');
  const name = cleanName(rawName);
  if (!NAME_RE.test(name)) fail(400, 'bad_name', '아이디는 띄어쓰기 없이 한글·영문·숫자로 12자 이내로 적어 주세요.');
  checkPasswordShape(password);
  const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
  const hash = await hashPassword(password, salt);
  let res;
  try {
    // 자리가 남아 있을 때만 넣는다 (동시에 만들어도 넘치지 않게)
    res = await env.DB.prepare(
      `INSERT INTO accounts (login, name, role, salt, hash, created_at)
       SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM accounts WHERE role = ?) < ?`,
    ).bind(loginKey(name), name, role, salt, hash, Date.now(), role, ROLE_MAX[role]).run();
  } catch (e) {
    if (/unique/i.test(String(e))) fail(409, 'name_taken', '이미 있는 아이디예요. 다른 아이디를 적어 주세요.');
    throw e;
  }
  if (!res.meta.changes) {
    fail(409, 'role_full', role === 'parent' ? '부모님 계정은 이미 2개 있어요. 로그인해 주세요.' : '학생 계정은 이미 있어요. 로그인해 주세요.');
  }
  const row = await env.DB.prepare('SELECT id FROM accounts WHERE login = ?').bind(loginKey(name)).first();
  return json({ token: await issueSession(env, row.id), me: { name, role } });
}

async function login(env, request) {
  await ensureOx(env);
  const { name: rawName, password } = await readJson(request);
  const name = cleanName(rawName);
  // 틀린 횟수는 IP + 아이디마다 센다 (한 계정을 계속 틀려도 다른 계정 로그인은 안 막히게). 전체 횟수는 같이 센다
  const ip = `${request.headers.get('cf-connecting-ip') || 'unknown'}:${loginKey(name).slice(0, 12)}`;
  const hourAgo = Date.now() - 3600_000;
  // ip 칸은 'IP:아이디'다. 아이디에는 ':'가 못 들어가서 끝이 ':아이디'인 것만 센다 (LIKE의 % _ 는 글자 그대로 보게 막는다)
  const nameLike = `%:${loginKey(name).slice(0, 12).replace(/[\\%_]/g, '\\$&')}`;
  const [mine, all] = await Promise.all([
    env.DB.prepare('SELECT COUNT(*) AS n FROM login_fails WHERE ip = ? AND at > ?').bind(ip, hourAgo).first(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM login_fails WHERE ip LIKE ? ESCAPE '\\' AND at > ?").bind(nameLike, hourAgo).first(),
  ]);
  if (mine.n >= FAIL_LIMIT_PER_IP || all.n >= FAIL_LIMIT_PER_NAME) {
    fail(429, 'too_many', '비밀번호를 너무 많이 틀렸어요. 1시간 뒤에 다시 해 주세요.');
  }
  const row = name ? await env.DB.prepare('SELECT id, name, role, salt, hash FROM accounts WHERE login = ?').bind(loginKey(name)).first() : null;
  const ok = row && typeof password === 'string' && safeEqual(await hashPassword(password, row.salt), row.hash);
  if (!ok) {
    await env.DB.batch([
      env.DB.prepare('INSERT INTO login_fails (ip, at) VALUES (?, ?)').bind(ip, Date.now()),
      env.DB.prepare('DELETE FROM login_fails WHERE at < ?').bind(Date.now() - 86400_000),
    ]);
    fail(401, 'wrong_password', '아이디나 비밀번호가 틀렸어요.');
  }
  return json({ token: await issueSession(env, row.id), me: { name: row.name, role: row.role } });
}

async function logout(env, request) {
  const t = bearer(request);
  if (t) {
    await ensureOx(env);
    await env.DB.prepare('DELETE FROM account_sessions WHERE token_hash = ?').bind(await sha256(t)).run();
  }
  return json({ ok: true });
}

/** 계정 지우기: 부모님만, 자기 계정은 못 지움 (비밀번호를 잊었거나 모르는 계정이 생겼을 때) */
async function deleteAccount(env, request) {
  const me = await whoAmI(env, request);
  if (me?.role !== 'parent') fail(403, 'not_parent', '부모님만 할 수 있어요.');
  const name = cleanName((await readJson(request)).name);
  const row = name ? await env.DB.prepare('SELECT id FROM accounts WHERE login = ?').bind(loginKey(name)).first() : null;
  if (!row) fail(404, 'no_account', '없는 계정이에요.');
  if (row.id === me.id) fail(400, 'self', '지금 로그인한 계정은 지울 수 없어요.');
  await env.DB.batch([
    env.DB.prepare('DELETE FROM account_sessions WHERE account_id = ?').bind(row.id),
    env.DB.prepare('DELETE FROM accounts WHERE id = ?').bind(row.id),
  ]);
  return json({ ok: true });
}

/** 책 정답 (학생 로그인한 폰에서만) */
async function getAnswers(env, request) {
  if (!(await isStudent(env, request))) fail(403, 'not_student', '학생 로그인을 해야 정답을 볼 수 있어요.');
  const rows = await env.DB.prepare('SELECT book, unit, step, num, kind, answer FROM ox_answers').raw();
  return json({ answers: rows });
}

async function setCheck(env, request) {
  await requireParent(env, request);
  const me = await whoAmI(env, request);
  const { date, taskId, on } = await readJson(request);
  if (typeof date !== 'string' || !DATE_RE.test(date) || typeof taskId !== 'string') fail(400, 'bad_check', '잘못된 요청이에요.');
  if (date > today(env)) fail(400, 'future', '아직 오지 않은 날은 체크할 수 없어요.');
  const plan = await loadPlan(env);
  if (!(plan[date] || []).some((t) => t.id === taskId)) fail(404, 'no_task', '진도표에 없는 항목이에요. 새로고침해 주세요.');
  if (on) {
    await env.DB.prepare('INSERT OR IGNORE INTO checks (date, task_id, checked_at, checked_by) VALUES (?, ?, ?, ?)').bind(date, taskId, Date.now(), me.name).run();
  } else {
    await env.DB.prepare('DELETE FROM checks WHERE date = ? AND task_id = ?').bind(date, taskId).run();
  }
  return json({ ok: true });
}

async function createRequest(env, request) {
  const body = await readJson(request);
  if (!['initial', 'change'].includes(body.kind)) fail(400, 'bad_kind', '잘못된 요청이에요.');
  const days = cleanDays(body.days, { allowEmptyDays: body.kind === 'change' });
  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : '';
  const pending = await env.DB.prepare("SELECT COUNT(*) AS n FROM requests WHERE status = 'pending'").first();
  if (pending.n >= 10) fail(429, 'too_many_pending', '승인 대기 중인 요청이 너무 많아요. 먼저 처리해 주세요.');
  const id = randomB64(9).replace(/[-_]/g, 'x');
  await env.DB.prepare('INSERT INTO requests (id, kind, days, note, status, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, body.kind, JSON.stringify(days), note, 'pending', Date.now()).run();
  return json({ id });
}

async function loadPendingRequest(env, id) {
  const row = await env.DB.prepare('SELECT * FROM requests WHERE id = ?').bind(id).first();
  if (!row) fail(404, 'no_request', '요청을 찾을 수 없어요.');
  if (row.status !== 'pending') fail(409, 'not_pending', '이미 처리된 요청이에요.');
  return { ...row, days: JSON.parse(row.days) };
}

async function decideRequest(env, request, id) {
  await requireParent(env, request);
  const me = await whoAmI(env, request);
  await ensureOx(env);
  const { status } = await readJson(request);
  if (!['approved', 'rejected'].includes(status)) fail(400, 'bad_status', '잘못된 요청이에요.');
  const req = await loadPendingRequest(env, id);
  const now = Date.now();
  if (status === 'rejected') {
    const res = await env.DB.prepare("UPDATE requests SET status = ?, decided_at = ?, decided_by = ? WHERE id = ? AND status = 'pending'")
      .bind(status, now, me.name, id).run();
    if (!res.meta.changes) fail(409, 'not_pending', '이미 처리된 요청이에요.');
    return json({ ok: true });
  }
  // 승인: 진도표를 읽은 뒤 다른 요청이 먼저 반영됐거나(진도표 버전이 달라짐) 이 요청이 이미 처리됐으면 아무것도 바꾸지 않는다.
  //   1) 요청 상태를 바꾸는 문장이 조건(대기 중 + 진도표 그대로)을 확인하고
  //   2) 진도표는 '1)이 실제로 바뀌었을 때만' 쓴다. 두 문장은 한 묶음이라 중간에 다른 요청이 끼어들 수 없다.
  const planRow = await env.DB.prepare('SELECT days, updated_at FROM plan WHERE id = 1').first();
  const base = planRow ? JSON.parse(planRow.days) : {};
  const version = planRow ? planRow.updated_at : 0;
  const next = applyRequest(base, req);
  const results = await env.DB.batch([
    env.DB.prepare(
      `UPDATE requests SET status = 'approved', decided_at = ?, decided_by = ?
       WHERE id = ? AND status = 'pending' AND COALESCE((SELECT updated_at FROM plan WHERE id = 1), 0) = ?`,
    ).bind(now, me.name, id, version),
    env.DB.prepare(
      `INSERT INTO plan (id, days, updated_at)
       SELECT 1, ?, ? WHERE EXISTS (SELECT 1 FROM requests WHERE id = ? AND status = 'approved' AND decided_at = ?)
       ON CONFLICT(id) DO UPDATE SET days = excluded.days, updated_at = excluded.updated_at`,
    ).bind(JSON.stringify(next), now, id, now),
  ]);
  if (!results[0].meta.changes) {
    await loadPendingRequest(env, id); // 이미 처리됐으면 여기서 not_pending
    fail(409, 'plan_changed', '그사이 진도표가 바뀌었어요. 새로고침하고 내용을 다시 보고 승인해 주세요.');
  }
  return json({ ok: true });
}

async function cancelRequest(env, request, id) {
  await loadPendingRequest(env, id);
  await env.DB.prepare("UPDATE requests SET status = 'cancelled', decided_at = ? WHERE id = ? AND status = 'pending'").bind(Date.now(), id).run();
  return json({ ok: true });
}

/**
 * 수분감 기록 저장. 여러 변경을 한 번에 받는다.
 *   { t: 'step', book, unit, step, count, start }
 *   { t: 'mark', book, unit, step, num, round, res: 'O'|'S'|'T'|'X'|null(지우기), date, ans?, auto?, age? }
 *       auto: 내 답을 넣어 자동 채점한 기록 (학생 계정이면 서버가 지금 정답으로 다시 채점한다)
 *       age: 찍은 지 몇 ms 지나서 보냈나 (끊겨 있던 폰의 옛 기록이 다른 기기에서 나중에 찍은 걸 덮지 않게)
 *   { t: 'note', id, book, unit, step, num, text, date }  문제별 코멘트 (학생 계정만), text: null이면 그 id를 지운다
 * 부모님 체크(checks)와는 다른 표에만 쓴다.
 */
async function denyParentOx(env, request) {
  if (await isParent(env, request)) {
    fail(403, 'parent_ox', '오답 기록은 학생 화면에서 해요. 부모님 모드에서는 볼 수만 있어요.');
  }
}

async function loadBooks(env) {
  const rows = await env.DB.prepare('SELECT * FROM ox_books ORDER BY created_at').all();
  return rows.results.map((r) => ({
    id: r.id, name: r.name, subjects: JSON.parse(r.subjects), sections: JSON.parse(r.sections),
    units: JSON.parse(r.units), ...(r.times ? { times: JSON.parse(r.times) } : {}), createdAt: r.created_at,
  }));
}

const newUnitId = () => `u${randomB64(6).toLowerCase().replace(/[^a-z0-9]/g, '').padEnd(5, '0').slice(0, 6)}`;

/**
 * 학생이 추가한 책 저장·지우기.
 *   { op: 'save', book: { id?, name, subjects, sections, units, times? } }  id가 없으면 새 책
 *   { op: 'delete', id }  그 책의 기록도 모두 지운다
 * 기본 책(수분감·뉴런·시냅스)은 고칠 수 없다.
 */
async function saveBook(env, request) {
  await denyParentOx(env, request);
  const body = await readJson(request);
  await ensureOx(env);
  const books = await loadBooks(env);
  setCustomSeries(books);
  const now = Date.now();
  if (body.op === 'delete') {
    const id = body.id;
    if (typeof id !== 'string' || isBuiltin(id) || !books.some((b) => b.id === id)) fail(404, 'no_book', '책을 찾을 수 없어요. 새로고침해 주세요.');
    const like = `${id}-%`;
    await env.DB.batch([
      env.DB.prepare('DELETE FROM ox_books WHERE id = ?').bind(id),
      env.DB.prepare('DELETE FROM ox_marks WHERE book LIKE ?').bind(like),
      env.DB.prepare('DELETE FROM ox_steps WHERE book LIKE ?').bind(like),
      env.DB.prepare('DELETE FROM ox_modes WHERE book LIKE ?').bind(like),
      env.DB.prepare('DELETE FROM ox_notes WHERE book LIKE ?').bind(like),
    ]);
    return json({ ok: true });
  }
  if (body.op !== 'save' || !body.book || typeof body.book !== 'object') fail(400, 'bad_book', '잘못된 요청이에요.');
  let id = body.book.id;
  if (id != null) {
    if (typeof id !== 'string' || isBuiltin(id)) fail(400, 'builtin', '기본 책은 고칠 수 없어요.');
    if (!books.some((b) => b.id === id)) fail(404, 'no_book', '책을 찾을 수 없어요. 새로고침해 주세요.');
  } else {
    if (books.length >= 30) fail(429, 'too_many_books', '책은 30권까지 추가할 수 있어요.');
    do { id = `c${randomB64(8).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 7)}`; } while (!SERIES_ID_RE.test(id) || allSeries().some((s) => s.id === id));
  }
  const r = cleanSeries({ ...body.book, id }, { others: allSeries(), newId: newUnitId });
  if (r.error) fail(400, 'bad_book', r.error);
  const v = r.value;
  await env.DB.prepare(
    `INSERT INTO ox_books (id, name, subjects, sections, units, times, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, subjects = excluded.subjects, sections = excluded.sections,
       units = excluded.units, times = COALESCE(excluded.times, ox_books.times), updated_at = excluded.updated_at`,
  ).bind(id, v.name, JSON.stringify(v.subjects), JSON.stringify(v.sections), JSON.stringify(v.units), v.times ? JSON.stringify(v.times) : null, now, now).run();
  return json({ id });
}

const LATE_MS = 60_000;           // 이만큼까지는 전송 시간 차이로 보고 나중에 온 것을 따른다
const MAX_AGE = 30 * 86400_000;

async function saveOx(env, request) {
  await denyParentOx(env, request);
  const { changes } = await readJson(request);
  if (!Array.isArray(changes) || changes.length === 0 || changes.length > 600) fail(400, 'bad_ox', '잘못된 요청이에요.');
  await ensureOx(env);
  const books = await loadBooks(env);
  const now = Date.now();
  const t = today(env);
  const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
  const stmts = [];
  // 코멘트는 학생 계정만 남기고 지울 수 있다
  const student = await isStudent(env, request);
  if (!student && changes.some((c) => c && c.t === 'note')) {
    fail(403, 'student_only', '코멘트는 학생 계정으로 로그인해야 남길 수 있어요.');
  }
  // 지워진 책(폰에 남아 있던 저장 안 된 기록)의 기록이 들어와서 아무도 안 보는 행으로 남지 않게 한다. (아래 반복문에는 await가 없어서 도중에 바뀌지 않는다)
  setCustomSeries(books);
  const noBook = () => fail(400, 'no_book', '없어진 책의 기록은 저장할 수 없어요. 새로고침해 주세요.');
  for (const c of changes) {
    if (c && c.t === 'note' && c.text == null) {
      if (typeof c.id !== 'string' || !NOTE_ID_RE.test(c.id)) fail(400, 'bad_ox', '잘못된 요청이에요.');
      stmts.push(env.DB.prepare('DELETE FROM ox_notes WHERE id = ?').bind(c.id));
      continue;
    }
    if (c && c.t === 'mode') {
      // 책 채점 방식: 'auto' 내 답 넣어 채점 | 'ox' ○✕만 찍기
      if (typeof c.book !== 'string' || !BOOK_ID_RE.test(c.book) || !MODES.includes(c.mode)) fail(400, 'bad_ox', '잘못된 요청이에요.');
      if (!bookInfo(c.book)) noBook();
      stmts.push(env.DB.prepare(
        `INSERT INTO ox_modes (book, mode, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(book) DO UPDATE SET mode = excluded.mode, updated_at = excluded.updated_at`,
      ).bind(c.book, c.mode, now));
      continue;
    }
    const ok = c && typeof c.book === 'string' && BOOK_ID_RE.test(c.book) && typeof c.unit === 'string' && ID_RE.test(c.unit)
      && Number.isInteger(c.step) && c.step >= 1 && c.step <= MAX_SECTIONS;
    if (!ok) fail(400, 'bad_ox', '잘못된 요청이에요.');
    if (!bookInfo(c.book)) noBook();
    if (c.t === 'step') {
      if (!int(c.count, 0, MAX_COUNT) || !int(c.start, 1, 9999)) fail(400, 'bad_ox', `문제 수는 0~${MAX_COUNT} 사이로 적어 주세요.`);
      stmts.push(env.DB.prepare(
        `INSERT INTO ox_steps (book, unit, step, count, start, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(book, unit, step) DO UPDATE SET count = excluded.count, start = excluded.start, updated_at = excluded.updated_at`,
      ).bind(c.book, c.unit, c.step, c.count, c.start, now));
    } else if (c.t === 'mark') {
      if (!int(c.num, 1, 9999 + MAX_COUNT) || !int(c.round, 0, 99)) fail(400, 'bad_ox', '잘못된 요청이에요.');
      if (c.ans != null && (typeof c.ans !== 'string' || !ANS_RE.test(c.ans))) fail(400, 'bad_ox', '답 형식이 잘못됐어요.');
      const at = now - (Number.isFinite(c.age) ? Math.min(Math.max(Math.round(c.age), 0), MAX_AGE) : 0); // 실제로 찍은 때
      const key = [c.book, c.unit, c.step, c.num];
      const same = 'book = ?1 AND unit = ?2 AND step = ?3 AND num = ?4';
      if (c.res === null) {
        // 처음 기록을 지우면 다시 본 기록도 같이 지운다. 그 뒤에 다른 기기에서 찍은 게 있으면 그대로 둔다
        const which = c.round === 0 ? same : `${same} AND round = ?6`;
        stmts.push(env.DB.prepare(`DELETE FROM ox_marks WHERE ${which} AND NOT EXISTS (SELECT 1 FROM ox_marks WHERE ${which} AND at > ?5)`)
          .bind(...key, at + LATE_MS, ...(c.round === 0 ? [] : [c.round])));
        continue;
      }
      if (!RESULTS.includes(c.res)) fail(400, 'bad_ox', '잘못된 요청이에요.');
      if (typeof c.date !== 'string' || !DATE_RE.test(c.date)) fail(400, 'bad_ox', '날짜가 잘못됐어요.');
      if (c.date > t) fail(400, 'future', '아직 오지 않은 날로는 기록할 수 없어요.');
      // 폰이 옛 정답으로 채점했을 수 있다(끊겨 있는 동안 정답이 고쳐짐) → 지금 정답으로 다시 채점. 학생 계정만 (아니면 답을 하나씩 보내서 정답을 알아낼 수 있다)
      const regrade = c.auto === true && student && c.round === 0 && c.ans != null;
      const result = regrade
        ? `COALESCE((SELECT CASE WHEN answer <> ?9 THEN 'X'
             WHEN EXISTS (SELECT 1 FROM ox_marks WHERE ${same} AND round = 0 AND result IN ('X', 'S')) THEN 'S'
             WHEN ?6 = 'X' THEN 'O' ELSE ?6 END FROM ox_answers WHERE ${same}), ?6)`
        : '?6';
      // 다시 본 결과(round 1~)는 처음 푼 기록이 있을 때만 남는다. 내 답이 안 왔으면(학생 로그인 안 한 폰) 이미 있는 내 답을 그대로 둔다
      stmts.push(env.DB.prepare(
        `INSERT INTO ox_marks (book, unit, step, num, round, result, date, at, ans)
         SELECT ?1, ?2, ?3, ?4, ?5, ${result}, ?7, ?8, COALESCE(?9, (SELECT ans FROM ox_marks WHERE ${same} AND round = ?5))
         WHERE ?5 = 0 OR EXISTS (SELECT 1 FROM ox_marks WHERE ${same} AND round = 0)
         ON CONFLICT(book, unit, step, num, round) DO UPDATE SET result = excluded.result, date = excluded.date,
           at = MAX(excluded.at, ox_marks.at), ans = excluded.ans
         WHERE excluded.at >= ox_marks.at - ${LATE_MS}`,
      ).bind(...key, c.round, c.res, c.date, at, c.ans == null ? null : normAnswer(c.ans)));
    } else if (c.t === 'note') {
      const text = typeof c.text === 'string' ? cleanNote(c.text) : '';
      if (typeof c.id !== 'string' || !NOTE_ID_RE.test(c.id) || !int(c.num, 1, 9999 + MAX_COUNT)) fail(400, 'bad_ox', '잘못된 요청이에요.');
      if (!text) fail(400, 'bad_note', '코멘트 내용을 적어 주세요.');
      if (text.length > NOTE_MAX) fail(400, 'bad_note', `코멘트는 ${NOTE_MAX}자까지 적을 수 있어요.`);
      if (typeof c.date !== 'string' || !DATE_RE.test(c.date) || c.date > t) fail(400, 'bad_ox', '날짜가 잘못됐어요.');
      // 같은 id로 다시 오면 (다시 보내기) 그대로 둔다
      stmts.push(env.DB.prepare('INSERT OR IGNORE INTO ox_notes (id, book, unit, step, num, text, date, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(c.id, c.book, c.unit, c.step, c.num, text, c.date, now));
    } else {
      fail(400, 'bad_ox', '잘못된 요청이에요.');
    }
  }
  await env.DB.batch(stmts);
  return json({ ok: true });
}

// ---------- 라우터 ----------

export async function onRequest({ request, env }) {
  const path = new URL(request.url).pathname.replace(/^\/api\/?/, '').replace(/\/$/, '');
  const method = request.method;
  try {
    if (method === 'GET' && path === 'state') return await getState(env, request);
    if (method === 'GET' && path === 'ox/answers') return await getAnswers(env, request);
    if (method === 'POST') {
      if (path === 'account/signup') return await signup(env, request);
      if (path === 'account/login') return await login(env, request);
      if (path === 'account/logout') return await logout(env, request);
      if (path === 'account/delete') return await deleteAccount(env, request);
      if (path === 'check') return await setCheck(env, request);
      if (path === 'requests') return await createRequest(env, request);
      if (path === 'ox') return await saveOx(env, request);
      if (path === 'ox/books') return await saveBook(env, request);
      let m = path.match(/^requests\/([A-Za-z0-9]+)\/decide$/);
      if (m) return await decideRequest(env, request, m[1]);
      m = path.match(/^requests\/([A-Za-z0-9]+)\/cancel$/);
      if (m) return await cancelRequest(env, request, m[1]);
    }
    return json({ error: 'not_found', message: '없는 주소예요.' }, 404);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.code, message: e.message }, e.status);
    console.error(e);
    return json({ error: 'server', message: '서버에 문제가 생겼어요. 잠시 후 다시 해 주세요.' }, 500);
  }
}
