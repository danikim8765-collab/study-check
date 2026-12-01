// 공부 체크 서버 API (Cloudflare Pages Functions + D1)
//
// 누구나:   GET  /api/state, POST /api/requests, POST /api/requests/:id/cancel
// 부모님만: POST /api/check, POST /api/requests/:id/decide, POST /api/parent/logout
// 로그인:   POST /api/parent/setup (한 번만), POST /api/parent/login

import { todayKST, applyRequest, newId } from '../../public/logic.js';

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

async function isParent(env, request) {
  const m = (request.headers.get('authorization') || '').match(/^Bearer (.+)$/);
  if (!m) return false;
  const row = await env.DB.prepare('SELECT 1 FROM sessions WHERE token_hash = ?').bind(await sha256(m[1])).first();
  return !!row;
}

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

// ---------- 처리 ----------

async function getState(env, request) {
  const [planRow, checkRows, parentRow, reqRows, parent] = await Promise.all([
    env.DB.prepare('SELECT days, updated_at FROM plan WHERE id = 1').first(),
    env.DB.prepare('SELECT date, task_id, checked_at FROM checks').all(),
    env.DB.prepare('SELECT created_at FROM parent WHERE id = 1').first(),
    env.DB.prepare('SELECT * FROM requests ORDER BY created_at DESC LIMIT 60').all(),
    isParent(env, request),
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
    isParent: parent,
    today: today(env),
  });
}

async function issueSession(env) {
  const token = randomB64(32);
  await env.DB.prepare('INSERT INTO sessions (token_hash, created_at) VALUES (?, ?)').bind(await sha256(token), Date.now()).run();
  return token;
}

function checkPasswordShape(pw) {
  if (typeof pw !== 'string' || pw.length < 6 || pw.length > 100) fail(400, 'weak_password', '비밀번호는 6자 이상이어야 해요.');
}

async function parentSetup(env, request) {
  const { password } = await readJson(request);
  checkPasswordShape(password);
  const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
  const hash = await hashPassword(password, salt);
  const res = await env.DB.prepare(
    'INSERT INTO parent (id, salt, hash, created_at) VALUES (1, ?, ?, ?) ON CONFLICT(id) DO NOTHING',
  ).bind(salt, hash, Date.now()).run();
  if (!res.meta.changes) fail(409, 'already_set', '이미 부모님 비밀번호가 정해져 있어요. 로그인해 주세요.');
  return json({ token: await issueSession(env) });
}

async function parentLogin(env, request) {
  const { password } = await readJson(request);
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const hourAgo = Date.now() - 3600_000;
  const [mine, all] = await Promise.all([
    env.DB.prepare('SELECT COUNT(*) AS n FROM login_fails WHERE ip = ? AND at > ?').bind(ip, hourAgo).first(),
    env.DB.prepare('SELECT COUNT(*) AS n FROM login_fails WHERE at > ?').bind(hourAgo).first(),
  ]);
  if (mine.n >= FAIL_LIMIT_PER_IP || all.n >= FAIL_LIMIT_TOTAL) {
    fail(429, 'too_many', '비밀번호를 너무 많이 틀렸어요. 1시간 뒤에 다시 해 주세요.');
  }
  const row = await env.DB.prepare('SELECT salt, hash FROM parent WHERE id = 1').first();
  if (!row) fail(404, 'not_set', '아직 부모님 비밀번호가 정해지지 않았어요.');
  const ok = typeof password === 'string' && safeEqual(await hashPassword(password, row.salt), row.hash);
  if (!ok) {
    await env.DB.batch([
      env.DB.prepare('INSERT INTO login_fails (ip, at) VALUES (?, ?)').bind(ip, Date.now()),
      env.DB.prepare('DELETE FROM login_fails WHERE at < ?').bind(Date.now() - 86400_000),
    ]);
    fail(401, 'wrong_password', '비밀번호가 틀렸어요.');
  }
  return json({ token: await issueSession(env) });
}

async function parentLogout(env, request) {
  const m = (request.headers.get('authorization') || '').match(/^Bearer (.+)$/);
  if (m) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(m[1])).run();
  return json({ ok: true });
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

// ---------- 라우터 ----------

export async function onRequest({ request, env }) {
  const path = new URL(request.url).pathname.replace(/^\/api\/?/, '').replace(/\/$/, '');
  const method = request.method;
  try {
    if (method === 'GET' && path === 'state') return await getState(env, request);
    if (method === 'POST') {
      if (path === 'parent/setup') return await parentSetup(env, request);
      if (path === 'parent/login') return await parentLogin(env, request);
      if (path === 'parent/logout') return await parentLogout(env, request);
      if (path === 'check') return await setCheck(env, request);
      if (path === 'requests') return await createRequest(env, request);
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
