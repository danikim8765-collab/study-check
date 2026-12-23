import * as L from './logic.js';
import { createOx } from './ox-ui.js';
import { onProxy } from './morph.js';

const $ = (id) => document.getElementById(id);

/** 안전하게 DOM 만들기 (사용자 입력은 항상 텍스트로만 들어감) */
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) { (el.__on ||= {})[k.slice(2)] = v; el.addEventListener(k.slice(2), onProxy); }
    else if (k === 'value' || (k in el && typeof v !== 'string')) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : String(kid));
  }
  return el;
}

function toast(msg, ms = 2600, action = null) {
  const t = $('toast');
  t.textContent = msg;
  if (action) {
    t.append(h('button', {
      type: 'button', class: 'toast-act',
      onclick: () => { t.hidden = true; action.fn(); },
    }, action.label));
  }
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, ms);
}

// ---------------- 상태 ----------------

const TOKEN_KEY = 'studycheck.token'; // 로그인한 계정 (부모님 또는 학생)
const ROLE_MAX = { parent: 2, student: 1 };
// 예전에 쓰던 부모님·학생 토큰 (계정으로 바뀌면서 더 안 씀)
try { localStorage.removeItem('studycheck.parentToken'); localStorage.removeItem('studycheck.studentToken'); } catch { /* 저장 불가 */ }
const API_TIMEOUT = 20000;
const POLL_MS = Number(new URLSearchParams(location.search).get('poll')) || 10000;

const state = {
  loaded: false,
  planDays: {},
  checks: {},
  checkedBy: {},
  accounts: [],                // [{ name, role, createdAt }]
  me: null,                    // 로그인한 계정 { name, role }
  requests: [],
  isParent: false,
  isStudent: false,
  view: 'day',
  date: null,
  today: L.todayKST(),
  draft: { upload: null, edits: {}, editor: null, note: '', info: '' },
  confirmKey: null,
};

const isParent = () => state.isParent;
const planDates = () => Object.keys(state.planDays).sort();
const hasPlan = () => planDates().length > 0;
const pendingRequests = () => state.requests.filter((r) => r.status === 'pending');

// ---------------- 서버 통신 ----------------

function getToken() {
  try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; }
}
function setToken(t) {
  try { if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); } catch { /* 저장 불가 */ }
  mutationSeq++; // 로그인·로그아웃 전에 보낸 요청의 응답은 옛날 계정의 것이라 버린다
}

class ApiError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

async function api(path, body) {
  const headers = {};
  const token = getToken();
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  let res;
  let data;
  const stop = new AbortController(); // 답이 영영 안 오는 요청 하나 때문에 저장과 새로고침이 멈춰 있지 않게
  const timeout = setTimeout(() => stop.abort(), API_TIMEOUT);
  try {
    res = await fetch(`api/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
      signal: stop.signal,
    });
    data = await res.json().catch((e) => { if (res.ok) throw e; return {}; }); // 성공인데 내용이 끊겼으면 다시 받는다
  } catch {
    throw new ApiError(0, 'network', '인터넷 연결을 확인해 주세요.');
  } finally {
    clearTimeout(timeout);
  }
  if (!res.ok) throw new ApiError(res.status, data.error || 'error', data.message || '문제가 생겼어요.');
  return data;
}

let lastStateJson = '';
let refreshing = null;
let mutationSeq = 0; // 저장 중에 받아온 옛날 상태로 화면이 되돌아가지 않게

/** 책 정답: 학생 로그인했을 때만, 정답이 바뀌었을 때만 다시 받는다 */
let answersVersion = null;
let answersLoading = false;
async function loadAnswers(data) {
  if (!data.isStudent) { answersVersion = null; ox.setAnswers(null); return; }
  const v = data.ox?.answersVersion ?? 0;
  if (v === answersVersion || answersLoading) return;
  answersLoading = true;
  try {
    const { answers } = await api('ox/answers');
    if (!getToken()) return; // 받는 사이에 로그아웃
    ox.setAnswers(answers);
    answersVersion = v;
    render({ keepPlan: true });
  } catch (e) {
    console.error(e); // 다음 새로고침 때 다시
  } finally {
    answersLoading = false;
  }
}

/** 서버에서 최신 상태를 받아와서, 바뀐 게 있을 때만 다시 그린다 */
function refresh() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try {
      // 저장·로그인·승인처럼 내가 바꾸는 중에 받은 상태는 옛날 것일 수 있다 → 버리고, 끝나면 다시 받는다 (이 안에서 기다려서, 부른 쪽은 최신 상태를 받은 뒤에 이어 간다)
      let data = null;
      for (let i = 0; i < 10 && !data; i++) {
        const seq = mutationSeq;
        const d = await api('state');
        if (seq === mutationSeq) data = d; else await new Promise((r) => setTimeout(r, 300));
      }
      if (!data) { setTimeout(refresh, 1000); return; }
      const { today, ...rest } = data;
      const j = JSON.stringify(rest);
      if (state.loaded) loadAnswers(data); // 정답은 state가 그대로여도 (받다가 실패했으면) 다시 받는다
      if (j === lastStateJson && state.loaded) return;
      const planChanged = !state.loaded || JSON.stringify(state.planDays) !== JSON.stringify(data.plan);
      const onlyChecks = state.loaded && !planChanged
        && JSON.stringify(state.requests) === JSON.stringify(data.requests)
        && JSON.stringify(state.me) === JSON.stringify(data.me ?? null)
        && JSON.stringify(state.accounts) === JSON.stringify(data.accounts || []);
      lastStateJson = j;
      state.planDays = data.plan || {};
      state.checks = data.checks || {};
      state.checkedBy = data.checkedBy || {};
      state.requests = data.requests || [];
      state.accounts = data.accounts || [];
      ox.setRaw(data.ox);
      if (state.me && !data.me && getToken()) setToken(''); // 세션이 끊김 (계정이 지워졌거나 로그아웃)
      state.me = data.me ?? null;
      state.isParent = !!data.isParent;
      state.isStudent = !!data.isStudent;
      if (!state.loaded) loadAnswers(data);
      state.loaded = true;
      render({ keepPlan: onlyChecks });
    } catch (e) {
      console.error(e);
      if (!state.loaded) {
        $('loading').hidden = false;
        $('loading').textContent = e.status >= 500
          ? '서버에 문제가 생겨서 데이터를 불러오지 못했어요. 잠시 뒤에 다시 열어 주세요. 기록은 그대로 있어요.'
          : '데이터를 불러오지 못했어요. 인터넷 연결을 확인하고 새로고침해 주세요.';
      }
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/** 내가 서버 내용을 바꾼 직후: 이미 날아가 있는 옛날 응답은 버리고 최신 상태를 받는다 */
function reload() {
  mutationSeq++;
  lastStateJson = '';
  return refresh();
}

function start() {
  refresh();
  // 다른 폰에서 바뀐 내용을 10초마다 확인 (화면이 켜져 있을 때만. 문제 타이머가 화면을 덮고 있으면 보이는 게 없으니 쉰다: 서버 무료 한도)
  setInterval(() => { if (document.visibilityState === 'visible' && !document.body.classList.contains('timing')) refresh(); }, POLL_MS);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });
  window.addEventListener('focus', () => refresh());
  window.addEventListener('pageshow', () => refresh());

  // 자정이 지나면 '오늘'을 바꾼다
  setInterval(() => {
    const t = L.todayKST();
    if (t !== state.today) { state.today = t; render({ keepPlan: true }); }
  }, 30000);
}

// ---------------- 렌더링 ----------------

function render({ keepPlan = false } = {}) {
  if (!state.loaded) return;
  $('loading').hidden = true;
  state.today = L.todayKST();
  const dates = planDates();
  if (!state.date || (dates.length && (state.date < dates[0] || state.date > dates[dates.length - 1]))) {
    state.date = defaultDate();
  }
  renderHeader();
  renderTotal();
  renderDay();
  renderHistory();
  renderOx();
  // 계획 탭에서 입력 중일 때는 다시 그리지 않는다 (입력 내용이 날아가지 않게)
  const typing = document.activeElement && $('planArea').contains(document.activeElement)
    && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
  if (!keepPlan && !typing) renderPlan();
  else if (typing) renderPlan.dirty = true;
  renderTabs();
}

// ---------------- 오답 O/X 기록 (부모님 체크와 별개) ----------------

const ox = createOx({
  h, api, toast,
  isParent: () => state.isParent,
  isStudent: () => state.isStudent,
  openStudentLogin: () => openLogin({ role: 'student' }),
  studentLogout: logout,
  myName: () => state.me?.name || '',
  today: () => state.today,
  rerender: () => render({ keepPlan: true }),
  refresh: reload,
  bump: () => { mutationSeq++; },
  goDay: (date) => { state.date = date; setView('day'); },
  openTab: () => setView('ox', { keepOxContext: true }),
});

function renderOx() {
  const area = $('oxArea');
  const a = document.activeElement;
  if (a && area.contains(a) && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA')) { renderOx.dirty = true; return; } // 입력 중에는 그대로 둔다
  renderOx.dirty = false;
  ox.render(area);
}

function defaultDate() {
  const dates = planDates();
  if (!dates.length) return state.today;
  if (state.today < dates[0]) return dates[0];
  if (state.today > dates[dates.length - 1]) return dates[dates.length - 1];
  return state.today;
}

function renderHeader() {
  const b = $('roleBtn');
  b.textContent = state.me ? `${state.me.name}${isParent() ? ' · 부모님' : ''}` : '로그인';
  b.classList.toggle('parent', isParent());
  b.classList.toggle('me', !!state.me);
  $('planTabLabel').textContent = isParent() ? '승인·계획' : '계획';
}

function renderTotal() {
  const sum = L.summarize(state.planDays, state.checks, state.today);
  if (!hasPlan()) {
    $('totalAmount').textContent = L.formatWon(0);
    $('totalSub').textContent = '진도표가 확정되면 계산돼요';
    return;
  }
  $('totalAmount').textContent = L.formatWon(sum.total);
  if (sum.rows.length === 0) {
    $('totalSub').textContent = `${L.formatDate(sum.firstDate)}부터 시작해요`;
  } else {
    $('totalSub').textContent = `${sum.rows.length}일 진행 · 1만 원 ${sum.fullDays}일 · 5천 원 ${sum.partialDays}일`;
  }
}

function checkTimeLabel(date, ts, by) {
  if (!ts) return '';
  const d = new Date(ts);
  const day = L.todayKST(d);
  const time = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
  const when = day === date ? time : `${Number(day.slice(5, 7))}/${Number(day.slice(8))} ${time}`;
  return by ? [h('span', { class: 'by' }, by), h('br'), when] : when;
}

function renderDay() {
  const view = $('view-day');
  const list = $('taskList');
  list.textContent = '';
  const dates = planDates();
  const date = state.date;
  const parent = isParent();

  if (!dates.length) {
    $('dayLabel').textContent = '진도표 없음';
    $('dayTag').textContent = '';
    $('dayResult').textContent = '';
    $('prevDay').disabled = $('nextDay').disabled = true;
    $('goToday').hidden = $('goYesterday').hidden = true;
    $('dayNote').textContent = '';
    list.append(h('li', { class: 'empty' },
      pendingRequests().some((r) => r.kind === 'initial')
        ? '진도표가 부모님 확정을 기다리고 있어요.'
        : '아직 확정된 진도표가 없어요. 계획 탭에서 엑셀 진도표를 올려 주세요.'));
    return;
  }
  $('goToday').hidden = $('goYesterday').hidden = false;

  const first = dates[0];
  const last = dates[dates.length - 1];
  $('dayLabel').textContent = L.formatDate(date);
  const diff = L.dayDiff(state.today, date);
  $('dayTag').textContent = diff === 0 ? '오늘' : diff === -1 ? '어제' : diff < 0 ? `${-diff}일 전` : `${diff}일 뒤`;
  $('prevDay').disabled = date <= first;
  $('nextDay').disabled = date >= last;
  $('goToday').classList.toggle('on', diff === 0);
  $('goYesterday').classList.toggle('on', diff === -1);
  $('goYesterday').disabled = L.addDays(state.today, -1) < first || L.addDays(state.today, -1) > last;
  $('goToday').disabled = state.today < first || state.today > last;

  const tasks = state.planDays[date] || [];
  const dayChecks = state.checks[date] || {};
  const r = L.dayResult(tasks, dayChecks);
  const future = date > state.today;

  const res = $('dayResult');
  res.textContent = '';
  if (tasks.length) {
    res.append(
      h('span', { class: 'dr-count' }, `${r.done}/${r.total} 완료 · ${r.percent}%`),
      h('span', { class: 'dr-reward' }, future ? '' : L.formatWon(r.reward)),
      h('div', { class: `bar${r.done === r.total ? ' full' : ''}` }, h('i', { style: `width:${r.percent}%` })),
      future ? null : h('span', { class: 'dr-hint' }, L.nextHint(r)),
    );
  }

  if (!tasks.length) {
    list.append(h('li', { class: 'empty' }, '이 날은 할 일이 없어요 (휴식)'));
  }
  for (const t of tasks) {
    const done = !!dayChecks[t.id];
    const inner = [
      h('span', { class: 'box', 'aria-hidden': 'true' }, '✓'),
      h('span', { class: 'body' },
        t.s ? h('span', { class: 'subj' }, t.s) : null,
        h('span', { class: 'text' }, t.t),
        ox.taskLine(t, date, { asText: parent })), // 부모님 화면은 카드 전체가 체크 버튼이라 글만
      h('span', { class: 'time' }, done ? checkTimeLabel(date, dayChecks[t.id], state.checkedBy[date]?.[t.id]) : ''),
    ];
    const cls = `task${done ? ' done' : ''}`;
    if (parent && !future) {
      list.append(h('li', null, h('button', {
        class: cls, type: 'button', 'aria-pressed': done ? 'true' : 'false',
        onclick: (e) => toggleCheck(date, t.id, !done, e.currentTarget),
      }, inner)));
    } else {
      list.append(h('li', null,
        h('div', { class: cls, 'aria-checked': done ? 'true' : 'false', 'aria-label': `${t.s ? `${t.s} ` : ''}${t.t}: ${done ? '체크됨' : '체크 안 됨'} (체크는 부모님만)` }, inner)));
    }
  }

  let note = '';
  if (future && tasks.length) note = '아직 오지 않은 날이라 체크할 수 없어요.';
  else if (parent && tasks.length) note = '한 항목을 누르면 체크돼요. 다시 누르면 취소돼요.';
  else if (!parent && tasks.length) note = '체크는 부모님만 할 수 있어요. 한 일은 카톡으로 보내 드리세요.';
  $('dayNote').textContent = note;
  view.dataset.date = date;
}

const checking = new Set(); // 저장 중인 항목 (같은 항목을 빠르게 두 번 누르면 체크·취소 요청의 도착 순서가 뒤바뀔 수 있어서, 저장이 끝날 때까지 한 번만 받는다)

async function toggleCheck(date, id, on, btn) {
  if (!isParent()) return;
  if (date > L.todayKST()) { toast('아직 오지 않은 날이에요'); return; }
  const ckey = `${date}/${id}`;
  if (checking.has(ckey)) return;
  checking.add(ckey);
  // 먼저 화면에 반영하고 서버에 저장 (실패하면 되돌림)
  const day = (state.checks[date] ||= {});
  const prev = day[id];
  const prevBy = state.checkedBy[date]?.[id];
  if (on) { day[id] = Date.now(); (state.checkedBy[date] ||= {})[id] = state.me?.name; } else delete day[id];
  render({ keepPlan: true });
  mutationSeq++;
  try {
    await api('check', { date, taskId: id, on });
    mutationSeq++;
  } catch (e) {
    console.error(e);
    mutationSeq++;
    if (prev) day[id] = prev; else delete day[id];
    const by = (state.checkedBy[date] ||= {});
    if (prevBy) by[id] = prevBy; else delete by[id];
    toast(e.message || '저장하지 못했어요. 인터넷 연결을 확인해 주세요.');
    render({ keepPlan: true });
  } finally {
    checking.delete(ckey);
  }
  reload();
}

function renderHistory() {
  const sum = L.summarize(state.planDays, state.checks, state.today);
  const stats = $('historyStats');
  stats.textContent = '';
  const list = $('historyList');
  list.textContent = '';
  if (!hasPlan()) {
    $('historyNote').textContent = '진도표가 확정되면 날짜별 기록이 보여요.';
    return;
  }
  stats.append(
    h('div', { class: 'stat' }, h('b', null, `${sum.fullDays}일`), h('span', null, '1만 원 (100%)')),
    h('div', { class: 'stat' }, h('b', null, `${sum.partialDays}일`), h('span', null, '5천 원 (80%↑)')),
    h('div', { class: 'stat' }, h('b', null, `${sum.upcoming}일`), h('span', null, '남은 날')),
  );
  for (const row of [...sum.rows].reverse()) {
    list.append(h('li', null, h('button', {
      class: `hrow${row.isToday ? ' today' : ''}`, type: 'button',
      onclick: () => { state.date = row.date; setView('day'); },
    },
    h('span', { class: 'hd' }, L.formatShort(row.date)),
    h('span', { class: 'hm' },
      `${row.done}/${row.total} · ${row.percent}%${row.isToday ? ' · 오늘' : ''}`,
      h('span', { class: `bar${row.done === row.total ? ' full' : ''}` }, h('i', { style: `width:${row.percent}%` }))),
    h('span', { class: `hw${row.reward ? '' : ' zero'}` }, row.reward ? L.formatWon(row.reward) : '0원'))));
  }
  $('historyNote').textContent = sum.rows.length
    ? '날짜를 누르면 그날 할 일을 볼 수 있어요. 지난 날짜도 부모님이 나중에 체크하면 금액이 바뀌어요.'
    : `${L.formatDate(sum.firstDate)}부터 기록이 쌓여요.`;
}

function renderTabs() {
  for (const t of document.querySelectorAll('.tab')) {
    const on = t.dataset.view === state.view;
    t.classList.toggle('on', on);
    t.setAttribute('aria-selected', on ? 'true' : 'false');
  }
  for (const v of ['day', 'history', 'ox', 'plan']) $(`view-${v}`).hidden = v !== state.view;
  const n = pendingRequests().length;
  $('planBadge').hidden = n === 0;
  $('planBadge').textContent = String(n);
}

function setView(v, { keepOxContext = false } = {}) {
  if (!keepOxContext) ox.leaveFrom();
  state.view = v;
  render();
  window.scrollTo(0, 0);
}

// ---------------- 계획 탭 ----------------

function tasksList(tasks) {
  return h('ul', null, tasks.map((t) => h('li', { class: 'same' }, t.s ? `[${t.s}] ` : '', t.t)));
}

function taskLabel(t) {
  return `${t.s ? `[${t.s}] ` : ''}${t.t}`;
}

/** 하루 치 변경 내용 (before -> after) */
function diffBlock(date, before, after) {
  const rows = L.diffTasks(before, after);
  const checked = state.checks[date] || {};
  const box = h('div', { class: 'diff-day' }, h('h4', null, L.formatDate(date)));
  if (!after.length) box.append(h('div', { class: 'deleted-day' }, '이 날 할 일 전부 삭제'));
  box.append(h('ul', null, rows.map((r) => {
    if (r.kind === 'changed') {
      return h('li', { class: 'changed' }, '수정: ', h('span', { class: 'was' }, taskLabel(r.before)), ' → ', taskLabel(r.task));
    }
    const sign = r.kind === 'added' ? '+ ' : r.kind === 'removed' ? '− ' : '· ';
    return h('li', { class: r.kind }, sign, taskLabel(r.task),
      r.kind === 'removed' && checked[r.task.id] ? h('span', { class: 'tag' }, '체크됐던 항목') : null);
  })));
  return box;
}

function planSummary(days) {
  const dates = Object.keys(days).sort();
  const count = dates.reduce((n, d) => n + days[d].length, 0);
  if (!dates.length) return '비어 있음';
  return `${dates[0].slice(0, 4)}년 ${L.formatShort(dates[0])} ~ ${L.formatShort(dates[dates.length - 1])} · ${dates.length}일 · ${count}개 항목`;
}

function fullPlanDetails(days, label) {
  const dates = Object.keys(days).sort();
  const det = h('details', { class: 'more' }, h('summary', null, label));
  det.addEventListener('toggle', () => {
    if (!det.open || det.dataset.filled) return;
    det.dataset.filled = '1';
    det.append(h('div', { class: 'scroll' }, dates.map((d) =>
      h('div', { class: 'diff-day' }, h('h4', null, L.formatDate(d)), tasksList(days[d])))));
  });
  return det;
}

// ---------------- 공부 달력 (진도표를 달력으로) ----------------

const calState = {};   // 달력마다 { month: 'YYYY-MM', sel: 'YYYY-MM-DD' }
const SUBJ_COLORS = ['#3182f6', '#f04452', '#03b26c', '#f59f00', '#8b5cf6', '#00a6b4', '#ea6b9b', '#6b7684'];
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

function subjectColor(subj, order) {
  const i = order.indexOf(subj);
  return SUBJ_COLORS[(i < 0 ? 0 : i) % SUBJ_COLORS.length];
}
const monthOf = (d) => d.slice(0, 7);
function addMonths(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}`;
}
const weekday = (d) => new Date(`${d}T00:00:00Z`).getUTCDay();

/**
 * 진도표 달력. days: { 'YYYY-MM-DD': [{ s, t }] }
 * checks가 있으면 지난 날의 체크 결과도 표시. flat: 카드 안에 넣을 때 (바깥 카드 없이)
 */
function planCalendar(days, { key, checks = null, flat = false }) {
  const dates = Object.keys(days).sort();
  const first = dates[0];
  const last = dates[dates.length - 1];
  const st = (calState[key] ||= {});
  const inPlan = (d) => d >= first && d <= last;
  if (!st.sel || !inPlan(st.sel)) st.sel = inPlan(state.today) ? state.today : first;
  if (!st.month || st.month < monthOf(first) || st.month > monthOf(last)) st.month = monthOf(st.sel);
  const [y, m] = st.month.split('-').map(Number);
  const nDays = new Date(Date.UTC(y, m, 0)).getUTCDate();
  // 과목 색: 진도표에 처음 나오는 순서대로
  const subjects = [];
  for (const d of dates) for (const t of days[d]) if (t.s && !subjects.includes(t.s)) subjects.push(t.s);

  const rerender = () => renderPlan();
  const box = h('div', { class: `cal${flat ? ' flat' : ' card'}`, 'data-cal': key });
  box.append(h('div', { class: 'cal-head' },
    h('button', { type: 'button', class: 'cal-nav', 'aria-label': '이전 달', disabled: st.month <= monthOf(first), onclick: () => { st.month = addMonths(st.month, -1); rerender(); } }, '‹'),
    h('span', { class: 'cal-title' }, `${y}년 ${m}월`),
    h('button', { type: 'button', class: 'cal-nav', 'aria-label': '다음 달', disabled: st.month >= monthOf(last), onclick: () => { st.month = addMonths(st.month, 1); rerender(); } }, '›')));
  box.append(h('div', { class: 'cal-wd' }, WEEKDAYS.map((w, i) => h('span', { class: i === 0 ? 'sun' : i === 6 ? 'sat' : '' }, w))));

  const grid = h('div', { class: 'cal-grid' });
  const lead = weekday(`${st.month}-01`);
  for (let i = 0; i < lead; i++) grid.append(h('span', { class: 'cal-cell blank' }));
  for (let n = 1; n <= nDays; n++) {
    const d = `${st.month}-${String(n).padStart(2, '0')}`;
    const tasks = days[d] || [];
    const wd = weekday(d);
    const cls = ['cal-cell'];
    if (!inPlan(d)) cls.push('out');
    else if (!tasks.length) cls.push('rest');
    if (d === state.today) cls.push('today');
    if (d === st.sel) cls.push('sel');
    if (wd === 0) cls.push('sun');
    if (wd === 6) cls.push('sat');
    let mark = null;
    if (checks && tasks.length && d <= state.today) {
      const r = L.dayResult(tasks, checks[d] || {});
      if (r.done === r.total) { cls.push('full'); mark = h('span', { class: 'cal-mark', 'aria-label': '다 함' }, '✓'); }
      else if (r.done) cls.push('part');
    }
    const daySubj = [...new Set(tasks.map((t) => t.s).filter(Boolean))];
    const kids = [
      h('span', { class: 'cal-num' }, n, mark),
      tasks.length ? h('span', { class: 'cal-dots' }, daySubj.slice(0, 4).map((sj) => h('i', { style: `background:${subjectColor(sj, subjects)}` })),
        daySubj.length === 0 ? h('i', { style: 'background:var(--muted)' }) : null) : null,
      // 넓은 화면(아이패드)에서는 할 일 글자도
      tasks.length ? h('span', { class: 'cal-lines' },
        tasks.slice(0, 3).map((t) => h('span', { class: 'cal-line' }, t.s ? h('b', { style: `color:${subjectColor(t.s, subjects)}` }, t.s) : null, ` ${t.t}`)),
        tasks.length > 3 ? h('span', { class: 'cal-more' }, `+${tasks.length - 3}`) : null) : null,
    ];
    const label = `${L.formatDate(d)} ${tasks.length ? `할 일 ${tasks.length}개` : inPlan(d) ? '휴식' : ''}`;
    grid.append(inPlan(d)
      ? h('button', { type: 'button', class: cls.join(' '), 'data-date': d, 'aria-label': label, 'aria-pressed': d === st.sel ? 'true' : 'false', onclick: () => { st.sel = d; rerender(); } }, kids)
      : h('span', { class: cls.join(' '), 'data-date': d }, kids));
  }
  box.append(grid);

  if (subjects.length) {
    box.append(h('div', { class: 'cal-legend' }, subjects.slice(0, 10).map((sj) =>
      h('span', null, h('i', { style: `background:${subjectColor(sj, subjects)}` }), sj))));
  }

  // 고른 날의 할 일
  const sel = st.sel;
  const tasks = days[sel] || [];
  const dayChecks = checks ? checks[sel] || {} : {};
  const panel = h('div', { class: 'cal-day' },
    h('div', { class: 'cal-day-head' },
      h('b', null, L.formatDate(sel)),
      h('span', { class: 'muted' }, tasks.length ? `할 일 ${tasks.length}개` : '휴식')));
  if (tasks.length) {
    panel.append(h('ul', { class: 'cal-tasks' }, tasks.map((t) => h('li', { class: dayChecks[t.id] ? 'done' : '' },
      h('i', { style: `background:${t.s ? subjectColor(t.s, subjects) : 'var(--muted)'}` }),
      h('span', null, t.s ? h('b', null, t.s) : null, t.s ? ' ' : '', t.t),
      checks && dayChecks[t.id] ? h('span', { class: 'cal-ok' }, '✓') : null))));
  }
  if (checks) {
    panel.append(h('button', { type: 'button', class: 'btn small cal-go', onclick: () => { state.date = sel; setView('day'); window.scrollTo(0, 0); } }, '할 일 화면에서 보기 ›'));
  }
  box.append(panel);
  return box;
}

const STATUS = { pending: '승인 대기', approved: '승인됨', rejected: '거절됨', cancelled: '취소됨' };

function fmtTime(ts) {
  if (!ts) return '';
  return new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(ts));
}

function requestCard(req) {
  const parent = isParent();
  const pending = req.status === 'pending';
  const title = req.kind === 'initial' ? '진도표 확정 요청' : '계획 수정 요청';
  const card = h('div', { class: `card req ${req.status}` },
    h('div', { class: 'req-head' }, h('h3', null, title), h('span', { class: `pill ${req.status}` }, STATUS[req.status] || req.status)),
    h('div', { class: 'muted' }, `요청 ${fmtTime(req.createdAt)}${req.decidedAt ? ` · 처리 ${fmtTime(req.decidedAt)}` : ''}${req.decidedBy ? ` · ${req.decidedBy}` : ''}`),
    req.note ? h('div', { class: 'req-note' }, req.note) : null,
  );

  const days = req.days || {};
  if (req.kind === 'initial') {
    card.append(h('p', null, planSummary(days)));
    if (pending && hasPlan()) {
      card.append(h('div', { class: 'warn-box' }, '이미 확정된 진도표가 있어요. 승인하면 진도표 전체가 이 내용으로 바뀌어요.'));
    }
    if (pending) card.append(planCalendar(days, { key: `req:${req.id}`, flat: true }));
    card.append(fullPlanDetails(days, '날짜별 목록으로 보기'));
  } else {
    const dates = Object.keys(days).sort();
    card.append(h('p', null, `바뀌는 날짜 ${dates.length}일`));
    const body = dates.map((d) => diffBlock(d, pending ? (state.planDays[d] || []) : [], days[d] || []));
    if (pending) {
      card.append(h('div', { class: dates.length > 4 ? 'scroll' : '' }, body));
    } else {
      const det = h('details', { class: 'more' }, h('summary', null, '요청 내용 보기'), h('div', { class: 'scroll' },
        dates.map((d) => h('div', { class: 'diff-day' }, h('h4', null, L.formatDate(d)),
          (days[d] || []).length ? tasksList(days[d]) : h('div', { class: 'deleted-day' }, '전부 삭제')))));
      card.append(det);
    }
  }

  if (pending && parent) {
    const key = `approve:${req.id}`;
    const confirming = state.confirmKey === key;
    card.append(h('div', { class: 'row-btns' },
      h('button', { class: 'btn bad', type: 'button', onclick: () => decide(req, 'rejected') }, '거절'),
      h('button', {
        class: 'btn good', type: 'button',
        onclick: () => {
          if (state.confirmKey !== key) {
            state.confirmKey = key;
            renderPlan();
            setTimeout(() => { if (state.confirmKey === key) { state.confirmKey = null; renderPlan(); } }, 5000);
            return;
          }
          state.confirmKey = null;
          decide(req, 'approved');
        },
      }, confirming ? '한 번 더 누르면 승인' : '승인')));
  } else if (pending) {
    card.append(h('p', { class: 'muted' }, '부모님이 승인하면 진도표에 반영돼요. 카톡으로 승인을 부탁드리세요.'),
      h('button', { class: 'btn small', type: 'button', onclick: () => cancelRequest(req) }, '요청 취소'));
  }
  return card;
}

async function decide(req, status) {
  if (!isParent()) return;
  try {
    await api(`requests/${req.id}/decide`, { status });
    toast(status === 'approved' ? '승인했어요. 진도표에 반영됐어요.' : '거절했어요.');
  } catch (e) {
    console.error(e);
    toast(e.message || '처리하지 못했어요. 새로고침 후 다시 해 주세요.');
  }
  await reload();
}

async function cancelRequest(req) {
  try {
    await api(`requests/${req.id}/cancel`, {});
    toast('요청을 취소했어요.');
  } catch (e) {
    console.error(e);
    toast(e.message || '취소하지 못했어요.');
  }
  await reload();
}

// ---- 엑셀 업로드 ----

function loadXLSX() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'vendor/xlsx.full.min.js';
    s.onload = () => res(window.XLSX);
    s.onerror = () => rej(new Error('엑셀 읽기 도구를 불러오지 못했어요'));
    document.head.append(s);
  });
}

async function readPlanFile(file) {
  const XLSX = await loadXLSX();
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  let firstResult = null;
  for (const name of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: '' });
    const result = L.parsePlanRows(rows, { today: state.today });
    const headerMissing = result.errors.some((e) => e.startsWith('제목 줄'));
    if (!headerMissing) return { ...result, sheet: name };
    firstResult ||= result;
  }
  return firstResult || { days: {}, errors: ['시트가 없어요.'], warnings: [] };
}

function fileButton(label, onFile, cls = 'btn primary block') {
  const input = h('input', {
    type: 'file', accept: '.xlsx,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv',
    onchange: async (e) => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!f) return;
      try {
        const result = await readPlanFile(f);
        onFile({ ...result, fileName: f.name });
      } catch (err) {
        console.error(err);
        toast('파일을 읽지 못했어요. 엑셀(.xlsx) 파일인지 확인해 주세요.');
      }
    },
  });
  return h('label', { class: `${cls} file-btn` }, label, input);
}

function formatGuide() {
  return h('div', null,
    h('table', { class: 'format' },
      h('tr', null, h('th', null, '날짜'), h('th', null, '과목'), h('th', null, '할 일')),
      h('tr', null, h('td', null, '2027-01-04'), h('td', null, '수학'), h('td', null, '쎈 B단계 p.30~45')),
      h('tr', null, h('td', null, ''), h('td', null, '영어'), h('td', null, '단어 Day 1~2')),
      h('tr', null, h('td', null, '2027-01-05'), h('td', null, '국어'), h('td', null, '비문학 3지문'))),
    h('p', { class: 'muted' }, '한 줄에 할 일 하나씩. 날짜 칸이 비어 있으면 위 줄과 같은 날로 봐요. 과목 칸은 비워도 돼요.'),
    h('a', { href: 'template.xlsx', download: '진도표_양식.xlsx' }, '진도표 엑셀 양식 받기'));
}

function messages(list, cls) {
  if (!list || !list.length) return null;
  return h('div', { class: cls }, h('ul', null, list.slice(0, 12).map((m) => h('li', null, m))),
    list.length > 12 ? `…외 ${list.length - 12}개` : null);
}

function noteField() {
  return h('label', { class: 'field' }, '부모님께 남길 말 (선택)',
    h('textarea', {
      rows: 2, maxLength: 500, placeholder: '예) 1월 셋째 주 수학 진도를 조금 늘렸어요',
      value: state.draft.note,
      oninput: (e) => { state.draft.note = e.target.value; },
    }));
}

async function submitRequest(kind, days) {
  const btns = $('planArea').querySelectorAll('button');
  btns.forEach((b) => { b.disabled = true; });
  try {
    await api('requests', { kind, days, note: state.draft.note.trim().slice(0, 500) });
    state.draft = { upload: null, edits: {}, editor: null, note: '', info: '' };
    toast('부모님께 승인 요청을 보냈어요. 카톡으로도 알려 드리세요.', 3500);
  } catch (e) {
    console.error(e);
    toast(e.message || '요청을 보내지 못했어요. 인터넷 연결을 확인해 주세요.');
  }
  renderPlan();
  await reload();
}

// ---- 학생: 첫 진도표 ----

function initialUploadSection(area) {
  const d = state.draft;
  const pendingInitial = pendingRequests().find((r) => r.kind === 'initial');
  if (pendingInitial && !d.upload) return;

  if (!d.upload) {
    area.append(h('div', { class: 'card' },
      h('h3', null, '진도표 올리기'),
      h('p', { class: 'muted' }, '엑셀 진도표를 올리면 부모님이 확정한 뒤부터 날짜별 할 일이 떠요.'),
      formatGuide(),
      h('div', { style: 'margin-top:12px' }, fileButton('엑셀 파일 선택', (r) => { d.upload = r; renderPlan(); }))));
    return;
  }
  const u = d.upload;
  const ok = !u.errors.length && Object.keys(u.days).length > 0;
  area.append(h('div', { class: 'card' },
    h('h3', null, '올린 진도표 확인'),
    h('p', { class: 'muted' }, u.fileName),
    messages(u.errors, 'err-box'),
    messages(u.warnings, 'warn-box'),
    ok ? h('p', null, h('b', null, planSummary(u.days))) : null,
    ok ? fullPlanDetails(u.days, '날짜별 내용 확인') : null,
    ok ? noteField() : null,
    h('div', { class: 'row-btns' },
      h('button', { class: 'btn', type: 'button', onclick: () => { d.upload = null; renderPlan(); } }, '다시 고르기'),
      ok ? h('button', {
        class: 'btn primary', type: 'button',
        onclick: () => submitRequest('initial', L.assignIds(u.days)),
      }, '확정 요청 보내기') : null)));
}

// ---- 학생: 수정 요청 ----

function changeSection(area) {
  const d = state.draft;
  const editDates = Object.keys(d.edits).sort();

  const card = h('div', { class: 'card' }, h('h3', null, '계획 수정 요청'),
    h('p', { class: 'muted' }, '진도표를 고치려면 부모님 승인이 필요해요. 바꿀 내용을 담아서 요청하세요.'));

  if (!d.editor) {
    card.append(h('div', { class: 'stack-btns' },
      h('button', {
        class: 'btn block', type: 'button',
        onclick: () => { openEditor(state.date && state.date >= state.today ? state.date : state.today); },
      }, '날짜 골라서 고치기'),
      fileButton('엑셀 다시 올리기', (r) => {
        if (r.errors.length) {
          d.upload = r; d.info = '';
        } else {
          // 엑셀 내용으로 변경안을 새로 만들기 때문에, 손으로 담아 둔 변경이 있으면 사라진다 → 먼저 확인
          if (Object.keys(d.edits).length && !window.confirm(`담아 둔 변경 ${Object.keys(d.edits).length}일이 있어요. 엑셀 내용으로 바꾸면 담아 둔 변경은 사라져요. 계속할까요?`)) return;
          d.upload = null;
          d.edits = L.changedDays(state.planDays, L.assignIds(r.days, state.planDays));
          const n = Object.keys(d.edits).length;
          d.info = n ? `엑셀과 지금 진도표를 비교해서 달라진 날짜 ${n}일을 담았어요.` : '지금 진도표와 똑같아요. 바뀐 내용이 없어요.';
          if (r.warnings.length) d.info += ` (${r.warnings.join(' ')})`;
        }
        renderPlan();
      }, 'btn block')));
    card.append(h('p', { class: 'muted' }, '엑셀을 다시 올리면 진도표 전체를 엑셀 내용으로 바꾸는 요청이 돼요. 엑셀에 없는 날짜는 삭제돼요.'));
  } else {
    card.append(editorBox());
  }
  if (d.upload && d.upload.errors.length) card.append(messages(d.upload.errors, 'err-box'));
  if (d.info) card.append(h('div', { class: 'warn-box' }, d.info));
  area.append(card);

  if (editDates.length) {
    area.append(h('div', { class: 'card' },
      h('h3', null, `담은 변경 ${editDates.length}일`),
      editDates.map((date) => {
        const blk = diffBlock(date, state.planDays[date] || [], d.edits[date]);
        blk.querySelector('h4').append(' ',
          h('button', { class: 'btn small ghost', type: 'button', onclick: () => openEditor(date) }, '고치기'),
          h('button', { class: 'btn small ghost', type: 'button', onclick: () => { delete d.edits[date]; renderPlan(); } }, '빼기'));
        return blk;
      }),
      noteField(),
      h('div', { class: 'row-btns' },
        h('button', { class: 'btn', type: 'button', onclick: () => { d.edits = {}; d.info = ''; renderPlan(); } }, '모두 지우기'),
        h('button', { class: 'btn primary', type: 'button', onclick: () => submitRequest('change', d.edits) }, '승인 요청 보내기'))));
  }
}

function openEditor(date) {
  const d = state.draft;
  const tasks = d.edits[date] || state.planDays[date] || [];
  d.editor = { date, rows: tasks.map((t) => ({ ...t })) };
  if (!d.editor.rows.length) d.editor.rows.push({ id: L.newId(), s: '', t: '' });
  d.info = '';
  renderPlan();
}

function editorBox() {
  const d = state.draft;
  const ed = d.editor;
  const box = h('div');
  box.append(h('label', { class: 'field' }, '고칠 날짜',
    h('input', {
      type: 'date', value: ed.date,
      onchange: (e) => {
        if (!e.target.value) return;
        // 날짜를 바꾸면 이 날짜에 쓰던 줄이 사라진다 → 담지 않은 내용이 있으면 먼저 확인
        const cleaned = ed.rows.map((r) => ({ id: r.id, s: r.s.trim().slice(0, 30), t: r.t.trim().slice(0, 200) })).filter((r) => r.t);
        if (!L.sameTasks(d.edits[ed.date] || state.planDays[ed.date] || [], cleaned)
          && !window.confirm('이 날짜에 고치던 내용을 아직 담지 않았어요. 날짜를 바꾸면 사라져요. 바꿀까요?')) {
          e.target.value = ed.date;
          return;
        }
        openEditor(e.target.value);
      },
    })));
  box.append(h('div', { class: 'muted' }, `${L.formatDate(ed.date)} 할 일 (과목 / 내용)`));
  ed.rows.forEach((row, i) => {
    box.append(h('div', { class: 'edit-row' },
      h('input', { value: row.s, placeholder: '과목', maxLength: 30, 'aria-label': '과목', oninput: (e) => { row.s = e.target.value; } }),
      h('input', { value: row.t, placeholder: '할 일', maxLength: 200, 'aria-label': '할 일', oninput: (e) => { row.t = e.target.value; } }),
      h('button', { type: 'button', 'aria-label': '이 항목 삭제', onclick: () => { ed.rows.splice(i, 1); renderPlan(); } }, '×')));
  });
  box.append(
    h('button', { class: 'btn small', type: 'button', onclick: () => { ed.rows.push({ id: L.newId(), s: '', t: '' }); renderPlan(); } }, '+ 항목 추가'),
    h('div', { class: 'row-btns' },
      h('button', { class: 'btn', type: 'button', onclick: () => { d.editor = null; renderPlan(); } }, '취소'),
      h('button', {
        class: 'btn primary', type: 'button',
        onclick: () => {
          const cleaned = ed.rows
            .map((r) => ({ id: r.id, s: r.s.trim().slice(0, 30), t: r.t.trim().slice(0, 200) }))
            .filter((r) => r.t);
          if (L.sameTasks(state.planDays[ed.date] || [], cleaned)) {
            delete d.edits[ed.date];
            toast('지금 진도표와 같아서 담지 않았어요.');
          } else {
            d.edits[ed.date] = cleaned;
          }
          d.editor = null;
          renderPlan();
        },
      }, '이 날짜 변경 담기')));
  if (ed.date < state.today) {
    box.append(h('div', { class: 'warn-box' }, '지난 날짜예요. 이미 체크된 항목을 지우면 그날 금액이 바뀔 수 있어요.'));
  }
  return box;
}

function renderPlan() {
  renderPlan.dirty = false;
  const area = $('planArea');
  area.textContent = '';
  const parent = isParent();
  const pend = pendingRequests();
  const done = state.requests.filter((r) => r.status !== 'pending').slice(0, 20);

  if (pend.length) {
    area.append(h('div', { class: 'section-title' }, parent ? `승인할 요청 ${pend.length}건` : '승인 대기 중'));
    pend.slice().reverse().forEach((r) => area.append(requestCard(r)));
  } else if (parent) {
    area.append(h('div', { class: 'card' }, h('h3', null, '승인할 요청이 없어요'),
      h('p', { class: 'muted' }, hasPlan() ? '학생이 계획을 바꾸고 싶으면 여기에 요청이 올라와요.' : '학생이 엑셀 진도표를 올리면 여기서 확정해 주세요.')));
  }

  if (hasPlan()) {
    area.append(h('div', { class: 'section-title' }, '공부 달력'),
      planCalendar(state.planDays, { key: 'plan', checks: state.checks }),
      h('div', { class: 'card cal-foot' }, h('p', { style: 'margin:0' }, `확정된 진도표 · ${planSummary(state.planDays)}`),
        fullPlanDetails(state.planDays, '전체 목록으로 보기')));
  }

  if (!parent) {
    area.append(h('div', { class: 'section-title' }, hasPlan() ? '계획 고치기' : '진도표'));
    if (hasPlan()) changeSection(area);
    else initialUploadSection(area);
  }

  if (done.length) {
    area.append(h('div', { class: 'section-title' }, '지난 요청'));
    done.forEach((r) => area.append(requestCard(r)));
  }

  accountSection(area);
}

// ---------------- 계정 ----------------

const ROLE_LABEL = { parent: '부모님', student: '학생' };
const slotsLeft = (role) => ROLE_MAX[role] - state.accounts.filter((a) => a.role === role).length;

function accountSection(area) {
  const me = state.me;
  const card = h('div', { class: 'card', id: 'accountCard' });
  area.append(h('div', { class: 'section-title' }, '계정'), card);
  if (!state.accounts.length) {
    card.append(h('p', { class: 'muted', style: 'margin-top:0' }, '아직 계정이 없어요. 부모님 2명, 학생 1명이 각자 처음 한 번 계정을 만들어요.'));
  }
  for (const a of state.accounts) {
    const mine = me && me.name === a.name;
    const key = `del:${a.name}`;
    const confirming = state.confirmKey === key;
    card.append(h('div', { class: 'acct' },
      h('span', { class: 'acct-main' },
        h('span', { class: 'acct-name' }, a.name, mine ? ' (나)' : ''),
        h('span', { class: 'acct-sub' }, `${ROLE_LABEL[a.role] || a.role} · 만든 때 ${fmtTime(a.createdAt)}`)),
      mine ? h('button', { class: 'btn small', type: 'button', onclick: logout }, '로그아웃')
        : isParent() ? h('button', {
          class: 'btn small bad', type: 'button',
          onclick: async () => {
            if (state.confirmKey !== key) {
              state.confirmKey = key;
              renderPlan();
              setTimeout(() => { if (state.confirmKey === key) { state.confirmKey = null; renderPlan(); } }, 5000);
              return;
            }
            state.confirmKey = null;
            try {
              await api('account/delete', { name: a.name });
              toast(`'${a.name}' 계정을 지웠어요.`);
            } catch (e) { toast(e.message); }
            reload();
          },
        }, confirming ? '한 번 더 누르면 지워요' : '지우기') : null));
  }
  const hints = [];
  if (isParent()) hints.push('비밀번호를 잊은 계정이나 모르는 계정은 지우고 다시 만들면 돼요.');
  else if (me) hints.push('이 폰에서는 로그인이 유지돼요.');
  if (state.accounts.some((a) => a.role === 'parent')) hints.push('부모님이 만들지 않은 부모님 계정이 있으면 지워 주세요.');
  if (hints.length) card.append(h('p', { class: 'muted', style: 'margin-bottom:0' }, hints.join(' ')));
  if (!me) card.append(h('button', { class: 'btn primary block', type: 'button', style: 'margin-top:12px', onclick: () => openLogin() }, '로그인'));
}


// ---------------- 로그인 (아이디 + 비밀번호, 계정 만들기) ----------------

const login = { mode: 'login', role: null };
// <dialog>의 showModal/close가 없는 오래된 브라우저(iOS 15.3 이하)에서는 open 속성으로 대신 연다
const dlg = () => $('loginDialog');
const openDlg = () => (dlg().showModal ? dlg().showModal() : dlg().setAttribute('open', ''));
const closeDlg = () => (dlg().close ? dlg().close() : dlg().removeAttribute('open'));
const dlgOpen = () => dlg().hasAttribute('open');

/** opts.role: 이 역할 계정이 아직 없으면 계정 만들기로 바로 */
function openLogin({ role = null, mode = null } = {}) {
  const canSignup = slotsLeft('parent') > 0 || slotsLeft('student') > 0;
  login.mode = mode || (!canSignup ? 'login' : !state.accounts.length || (role && slotsLeft(role) > 0) ? 'signup' : 'login');
  login.role = role && slotsLeft(role) > 0 ? role : null;
  $('loginName').value = $('pw1').value = $('pw2').value = '';
  drawLogin();
  openDlg();
  setTimeout(() => (login.mode === 'signup' && !login.role ? null : $('loginName').focus()), 50);
}

function drawLogin() {
  const signup = login.mode === 'signup';
  if (signup && login.role && slotsLeft(login.role) <= 0) login.role = null;
  $('loginTitle').textContent = signup ? '계정 만들기' : '로그인';
  $('loginDesc').textContent = signup
    ? '처음 한 번만 만들어요. 부모님 계정은 2개, 학생 계정은 1개까지예요. 아이디는 체크한 사람으로 보여요(예: 엄마).'
    : '아이디와 비밀번호를 넣어 주세요.';
  $('roleWrap').hidden = !signup;
  for (const b of document.querySelectorAll('.role-opt')) {
    const r = b.dataset.role;
    const left = slotsLeft(r);
    b.textContent = '';
    b.append(ROLE_LABEL[r], h('small', null, left > 0 ? (r === 'parent' ? `체크·승인 · ${left}자리 남음` : '정답·자동 채점') : '이미 다 만들었어요'));
    b.disabled = left <= 0;
    b.classList.toggle('on', login.role === r);
    b.setAttribute('aria-checked', login.role === r ? 'true' : 'false');
  }
  $('loginName').autocomplete = signup ? 'off' : 'username';
  $('pw2Wrap').hidden = !signup;
  $('pw2').required = signup;
  $('pw1').autocomplete = signup ? 'new-password' : 'current-password';
  $('loginSubmit').textContent = signup ? '계정 만들기' : '로그인';
  $('loginError').textContent = '';
  const canSignup = slotsLeft('parent') > 0 || slotsLeft('student') > 0;
  $('loginSwitch').hidden = !signup && !canSignup;
  $('loginSwitch').textContent = signup ? '이미 계정이 있으면 로그인 ›' : '처음이면 계정 만들기 ›';
}

async function submitLogin(e) {
  e.preventDefault();
  const signup = login.mode === 'signup';
  const name = $('loginName').value.replace(/\s+/g, '');
  const pw = $('pw1').value;
  const err = $('loginError');
  err.textContent = '';
  if (signup && !login.role) { err.textContent = '부모님인지 학생인지 골라 주세요.'; return; }
  if (!name) { err.textContent = '아이디를 적어 주세요.'; return; }
  if (pw.length < 6) { err.textContent = '비밀번호는 6자 이상이어야 해요.'; return; }
  if (signup && pw !== $('pw2').value) { err.textContent = '두 비밀번호가 달라요.'; return; }
  $('loginSubmit').disabled = true;
  try {
    const r = signup
      ? await api('account/signup', { name, role: login.role, password: pw })
      : await api('account/login', { name, password: pw });
    setToken(r.token);
    closeDlg();
    toast(signup ? `'${r.me.name}' 계정을 만들었어요.` : `${r.me.name}(으)로 로그인했어요.`);
    answersVersion = null;
    await reload();
  } catch (ex) {
    console.error(ex);
    err.textContent = ex.message;
    if (ex.code === 'role_full' || ex.code === 'name_taken') { reload().then(() => { if (dlgOpen()) { const m = err.textContent; drawLogin(); err.textContent = m; } }); }
  } finally {
    $('loginSubmit').disabled = false;
  }
}

async function logout() {
  try { await api('account/logout', {}); } catch { /* 연결이 안 돼도 이 폰에서는 로그아웃 */ }
  setToken('');
  Object.assign(state, { me: null, isParent: false, isStudent: false });
  answersVersion = null;
  ox.setAnswers(null);
  lastStateJson = '';
  render();
  toast('로그아웃했어요.');
  reload();
}

// ---------------- 이벤트 ----------------

$('roleBtn').addEventListener('click', async () => {
  if (state.me) { // 계정 칸으로
    setView('plan');
    setTimeout(() => $('accountCard')?.scrollIntoView({ block: 'center' }), 50);
    return;
  }
  await refresh(); // 계정이 이미 있는지 최신 상태로 확인
  if (!state.me) openLogin();
});
for (const b of document.querySelectorAll('.role-opt')) {
  b.addEventListener('click', () => { login.role = b.dataset.role; drawLogin(); $('loginName').focus(); });
}
$('loginSwitch').addEventListener('click', () => { login.mode = login.mode === 'signup' ? 'login' : 'signup'; drawLogin(); });
$('loginForm').addEventListener('submit', submitLogin);
$('loginCancel').addEventListener('click', closeDlg);
$('prevDay').addEventListener('click', () => { state.date = L.addDays(state.date, -1); render({ keepPlan: true }); });
$('nextDay').addEventListener('click', () => { state.date = L.addDays(state.date, 1); render({ keepPlan: true }); });
$('goToday').addEventListener('click', () => { state.date = state.today; render({ keepPlan: true }); });
$('goYesterday').addEventListener('click', () => { state.date = L.addDays(state.today, -1); render({ keepPlan: true }); });
for (const t of document.querySelectorAll('.tab')) t.addEventListener('click', () => setView(t.dataset.view));
$('oxArea').addEventListener('focusout', () => {
  setTimeout(() => {
    if (renderOx.dirty && !$('oxArea').contains(document.activeElement)) renderOx();
  }, 0);
});
$('planArea').addEventListener('focusout', () => {
  setTimeout(() => {
    if (renderPlan.dirty && !$('planArea').contains(document.activeElement)) renderPlan();
  }, 0);
});

start();
