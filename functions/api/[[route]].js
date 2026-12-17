// 공부 체크 서버 API (Cloudflare Pages Functions + D1)
//
// 누구나:   GET  /api/state, POST /api/requests, POST /api/requests/:id/cancel
// 부모님만: POST /api/check, POST /api/requests/:id/decide, POST /api/parent/logout
// 학생만:   POST /api/ox (오답 O/△/X 기록), POST /api/ox/books (책 추가·고치기·지우기)
//           부모님 모드에서는 볼 수만 있음
// 학생 로그인: POST /api/student/setup (한 번만), /api/student/login, /api/student/logout
//           GET /api/ox/answers (책 정답: 학생 로그인한 폰에서만)
// 로그인:   POST /api/parent/setup (한 번만), POST /api/parent/login

import { todayKST, applyRequest, newId } from '../../public/logic.js';
import { BOOK_ID_RE, RESULTS, MODES, MAX_COUNT, MAX_SECTIONS, SERIES_ID_RE, cleanSeries, isBuiltin, setCustomSeries, allSeries, ID_RE, ANS_RE, normAnswer } from '../../public/ox.js';

const MAX_BODY = 400_000;
const FAIL_LIMIT_PER_IP = 10;   // 한 시간에 IP당 비밀번호 틀림 허용 횟수
const FAIL_LIMIT_TOTAL = 30;    // 한 시간에 전체 허용 횟수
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

// 부모님 토큰은 Authorization 헤더, 학생 토큰은 X-Student-Token 헤더로 온다
const ROLES = {
  parent: { table: 'parent', sessions: 'sessions', name: '부모님', token: (r) => (r.headers.get('authorization') || '').match(/^Bearer (.+)$/)?.[1] },
  student: { table: 'student', sessions: 'student_sessions', name: '학생', token: (r) => r.headers.get('x-student-token') || null },
};

async function hasSession(env, request, role) {
  const R = ROLES[role];
  const t = R.token(request);
  if (!t) return false;
  if (role === 'student') await ensureOx(env);
  const row = await env.DB.prepare(`SELECT 1 FROM ${R.sessions} WHERE token_hash = ?`).bind(await sha256(t)).first();
  return !!row;
}

const isParent = (env, request) => hasSession(env, request, 'parent');
const isStudent = (env, request) => hasSession(env, request, 'student');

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

// ---------- 수분감 기록 표 (없으면 만든다: 이미 배포된 DB에 따로 손대지 않아도 되게) ----------

const OX_SCHEMA = [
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
  `CREATE TABLE IF NOT EXISTS student (id INTEGER PRIMARY KEY CHECK (id = 1), salt TEXT NOT NULL, hash TEXT NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS student_sessions (token_hash TEXT PRIMARY KEY, created_at INTEGER NOT NULL)`,
];
let oxReady = null;
function ensureOx(env) {
  oxReady ||= (async () => {
    await env.DB.batch(OX_SCHEMA.map((q) => env.DB.prepare(q)));
    // 처음 만든 ox_marks에는 '내 답' 칸이 없었다: 없으면 붙인다
    const cols = await env.DB.prepare('PRAGMA table_info(ox_marks)').all();
    if (!cols.results.some((c) => c.name === 'ans')) {
      try { await env.DB.prepare('ALTER TABLE ox_marks ADD COLUMN ans TEXT').run(); } catch (e) { if (!/duplicate/i.test(String(e))) throw e; }
    }
  })().catch((e) => { oxReady = null; throw e; });
  return oxReady;
}

// ---------- 처리 ----------

async function getState(env, request) {
  await ensureOx(env);
  const student = await isStudent(env, request);
  const [planRow, checkRows, parentRow, reqRows, parent, oxSteps, oxMarks, oxBooks, studentRow, keyed, oxModes] = await Promise.all([
    env.DB.prepare('SELECT days, updated_at FROM plan WHERE id = 1').first(),
    env.DB.prepare('SELECT date, task_id, checked_at FROM checks').all(),
    env.DB.prepare('SELECT created_at FROM parent WHERE id = 1').first(),
    env.DB.prepare('SELECT * FROM requests ORDER BY created_at DESC LIMIT 60').all(),
    isParent(env, request),
    env.DB.prepare('SELECT book, unit, step, count, start FROM ox_steps').raw(),
    // 내 답(ans)은 학생 로그인한 폰에만 보낸다 (맞힌 문제의 내 답 = 정답이라서)
    env.DB.prepare(`SELECT book, unit, step, num, round, result, date, at${student ? ', ans' : ''} FROM ox_marks`).raw(),
    loadBooks(env),
    env.DB.prepare('SELECT created_at FROM student WHERE id = 1').first(),
    // 정답이 들어 있는 구분 목록과 마지막으로 바뀐 때 (정답 자체는 아님)
    env.DB.prepare('SELECT book, unit, step, COUNT(*) AS n, MAX(updated_at) AS v FROM ox_answers GROUP BY book, unit, step').raw(),
    env.DB.prepare('SELECT book, mode FROM ox_modes').raw(),
  ]);
  const checks = {};
  for (const r of checkRows.results) (checks[r.date] ||= {})[r.task_id] = r.checked_at;
  return json({
    plan: planRow ? JSON.parse(planRow.days) : {},
    planUpdatedAt: planRow ? planRow.updated_at : null,
    checks,
    parentSetAt: parentRow ? parentRow.created_at : null,
    requests: reqRows.results.map((r) => ({
      id: r.id, kind: r.kind, days: JSON.parse(r.days), note: r.note, status: r.status,
      createdAt: r.created_at, decidedAt: r.decided_at,
    })),
    ox: {
      books: oxBooks, steps: oxSteps, marks: oxMarks, modes: oxModes,
      keyed: keyed.map(([b, u, s, n]) => [b, u, s, n]),
      answersVersion: keyed.reduce((m, r) => Math.max(m, r[4] || 0), 0),
    },
    isParent: parent,
    isStudent: student,
    studentSetAt: studentRow ? studentRow.created_at : null,
    today: today(env),
  });
}

async function issueSession(env, role = 'parent') {
  const token = randomB64(32);
  await env.DB.prepare(`INSERT INTO ${ROLES[role].sessions} (token_hash, created_at) VALUES (?, ?)`).bind(await sha256(token), Date.now()).run();
  return token;
}

function checkPasswordShape(pw) {
  if (typeof pw !== 'string' || pw.length < 6 || pw.length > 100) fail(400, 'weak_password', '비밀번호는 6자 이상이어야 해요.');
}

/** 비밀번호 정하기 (부모님·학생 각각 한 번만) */
async function roleSetup(env, request, role) {
  const R = ROLES[role];
  if (role === 'student') await ensureOx(env);
  const { password } = await readJson(request);
  checkPasswordShape(password);
  const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
  const hash = await hashPassword(password, salt);
  const res = await env.DB.prepare(
    `INSERT INTO ${R.table} (id, salt, hash, created_at) VALUES (1, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
  ).bind(salt, hash, Date.now()).run();
  if (!res.meta.changes) fail(409, 'already_set', `이미 ${R.name} 비밀번호가 정해져 있어요. 로그인해 주세요.`);
  return json({ token: await issueSession(env, role) });
}

async function roleLogin(env, request, role) {
  const R = ROLES[role];
  if (role === 'student') await ensureOx(env);
  const { password } = await readJson(request);
  // IP당 틀린 횟수는 부모님·학생 따로 센다 (학생이 틀려서 부모님 로그인이 막히지 않게). 전체 횟수는 같이 센다
  const rawIp = request.headers.get('cf-connecting-ip') || 'unknown';
  const ip = role === 'parent' ? rawIp : `${role}:${rawIp}`;
  const hourAgo = Date.now() - 3600_000;
  const [mine, all] = await Promise.all([
    env.DB.prepare('SELECT COUNT(*) AS n FROM login_fails WHERE ip = ? AND at > ?').bind(ip, hourAgo).first(),
    env.DB.prepare('SELECT COUNT(*) AS n FROM login_fails WHERE at > ?').bind(hourAgo).first(),
  ]);
  if (mine.n >= FAIL_LIMIT_PER_IP || all.n >= FAIL_LIMIT_TOTAL) {
    fail(429, 'too_many', '비밀번호를 너무 많이 틀렸어요. 1시간 뒤에 다시 해 주세요.');
  }
  const row = await env.DB.prepare(`SELECT salt, hash FROM ${R.table} WHERE id = 1`).first();
  if (!row) fail(404, 'not_set', `아직 ${R.name} 비밀번호가 정해지지 않았어요.`);
  const ok = typeof password === 'string' && safeEqual(await hashPassword(password, row.salt), row.hash);
  if (!ok) {
    await env.DB.batch([
      env.DB.prepare('INSERT INTO login_fails (ip, at) VALUES (?, ?)').bind(ip, Date.now()),
      env.DB.prepare('DELETE FROM login_fails WHERE at < ?').bind(Date.now() - 86400_000),
    ]);
    fail(401, 'wrong_password', '비밀번호가 틀렸어요.');
  }
  return json({ token: await issueSession(env, role) });
}

async function roleLogout(env, request, role) {
  const R = ROLES[role];
  const t = R.token(request);
  if (t) await env.DB.prepare(`DELETE FROM ${R.sessions} WHERE token_hash = ?`).bind(await sha256(t)).run();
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
  const { date, taskId, on } = await readJson(request);
  if (typeof date !== 'string' || !DATE_RE.test(date) || typeof taskId !== 'string') fail(400, 'bad_check', '잘못된 요청이에요.');
  if (date > today(env)) fail(400, 'future', '아직 오지 않은 날은 체크할 수 없어요.');
  const plan = await loadPlan(env);
  if (!(plan[date] || []).some((t) => t.id === taskId)) fail(404, 'no_task', '진도표에 없는 항목이에요. 새로고침해 주세요.');
  if (on) {
    await env.DB.prepare('INSERT OR IGNORE INTO checks (date, task_id, checked_at) VALUES (?, ?, ?)').bind(date, taskId, Date.now()).run();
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
  const { status } = await readJson(request);
  if (!['approved', 'rejected'].includes(status)) fail(400, 'bad_status', '잘못된 요청이에요.');
  const req = await loadPendingRequest(env, id);
  const now = Date.now();
  const stmts = [
    env.DB.prepare("UPDATE requests SET status = ?, decided_at = ? WHERE id = ? AND status = 'pending'").bind(status, now, id),
  ];
  if (status === 'approved') {
    const next = applyRequest(await loadPlan(env), req);
    stmts.push(env.DB.prepare(
      'INSERT INTO plan (id, days, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET days = excluded.days, updated_at = excluded.updated_at',
    ).bind(JSON.stringify(next), now));
  }
  await env.DB.batch(stmts); // 한꺼번에 처리 (중간에 실패하면 아무것도 안 바뀜)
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
 *   { t: 'mark', book, unit, step, num, round, res: 'O'|'T'|'X'|null(지우기), date }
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
    units: JSON.parse(r.units), createdAt: r.created_at,
  }));
}

const newUnitId = () => `u${randomB64(6).toLowerCase().replace(/[^a-z0-9]/g, '').padEnd(5, '0').slice(0, 6)}`;

/**
 * 학생이 추가한 책 저장·지우기.
 *   { op: 'save', book: { id?, name, subjects, sections, units } }  id가 없으면 새 책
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
    `INSERT INTO ox_books (id, name, subjects, sections, units, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, subjects = excluded.subjects, sections = excluded.sections,
       units = excluded.units, updated_at = excluded.updated_at`,
  ).bind(id, v.name, JSON.stringify(v.subjects), JSON.stringify(v.sections), JSON.stringify(v.units), now, now).run();
  return json({ id });
}

async function saveOx(env, request) {
  await denyParentOx(env, request);
  const { changes } = await readJson(request);
  if (!Array.isArray(changes) || changes.length === 0 || changes.length > 600) fail(400, 'bad_ox', '잘못된 요청이에요.');
  await ensureOx(env);
  const now = Date.now();
  const t = today(env);
  const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
  const stmts = [];
  for (const c of changes) {
    if (c && c.t === 'mode') {
      // 책 채점 방식: 'auto' 내 답 넣어 채점 | 'ox' ○✕만 찍기
      if (typeof c.book !== 'string' || !BOOK_ID_RE.test(c.book) || !MODES.includes(c.mode)) fail(400, 'bad_ox', '잘못된 요청이에요.');
      stmts.push(env.DB.prepare(
        `INSERT INTO ox_modes (book, mode, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(book) DO UPDATE SET mode = excluded.mode, updated_at = excluded.updated_at`,
      ).bind(c.book, c.mode, now));
      continue;
    }
    const ok = c && typeof c.book === 'string' && BOOK_ID_RE.test(c.book) && typeof c.unit === 'string' && ID_RE.test(c.unit)
      && Number.isInteger(c.step) && c.step >= 1 && c.step <= MAX_SECTIONS;
    if (!ok) fail(400, 'bad_ox', '잘못된 요청이에요.');
    if (c.t === 'step') {
      if (!int(c.count, 0, MAX_COUNT) || !int(c.start, 1, 9999)) fail(400, 'bad_ox', `문제 수는 0~${MAX_COUNT} 사이로 적어 주세요.`);
      stmts.push(env.DB.prepare(
        `INSERT INTO ox_steps (book, unit, step, count, start, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(book, unit, step) DO UPDATE SET count = excluded.count, start = excluded.start, updated_at = excluded.updated_at`,
      ).bind(c.book, c.unit, c.step, c.count, c.start, now));
    } else if (c.t === 'mark') {
      if (!int(c.num, 1, 9999 + MAX_COUNT) || !int(c.round, 0, 99)) fail(400, 'bad_ox', '잘못된 요청이에요.');
      if (c.ans != null && (typeof c.ans !== 'string' || !ANS_RE.test(c.ans))) fail(400, 'bad_ox', '답 형식이 잘못됐어요.');
      const key = [c.book, c.unit, c.step, c.num];
      if (c.res === null) {
        stmts.push(c.round === 0
          ? env.DB.prepare('DELETE FROM ox_marks WHERE book = ? AND unit = ? AND step = ? AND num = ?').bind(...key)
          : env.DB.prepare('DELETE FROM ox_marks WHERE book = ? AND unit = ? AND step = ? AND num = ? AND round = ?').bind(...key, c.round));
        continue;
      }
      if (!RESULTS.includes(c.res)) fail(400, 'bad_ox', '잘못된 요청이에요.');
      if (typeof c.date !== 'string' || !DATE_RE.test(c.date)) fail(400, 'bad_ox', '날짜가 잘못됐어요.');
      if (c.date > t) fail(400, 'future', '아직 오지 않은 날로는 기록할 수 없어요.');
      // 다시 본 결과(round 1~)는 처음 푼 기록이 있을 때만 남는다
      stmts.push(env.DB.prepare(
        `INSERT OR REPLACE INTO ox_marks (book, unit, step, num, round, result, date, at, ans)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE ? = 0 OR EXISTS (SELECT 1 FROM ox_marks WHERE book = ? AND unit = ? AND step = ? AND num = ? AND round = 0)`,
      ).bind(...key, c.round, c.res, c.date, now, c.ans == null ? null : normAnswer(c.ans), c.round, ...key));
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
      if (path === 'parent/setup') return await roleSetup(env, request, 'parent');
      if (path === 'parent/login') return await roleLogin(env, request, 'parent');
      if (path === 'parent/logout') return await roleLogout(env, request, 'parent');
      if (path === 'student/setup') return await roleSetup(env, request, 'student');
      if (path === 'student/login') return await roleLogin(env, request, 'student');
      if (path === 'student/logout') return await roleLogout(env, request, 'student');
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
