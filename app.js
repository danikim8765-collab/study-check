import { firebaseConfig } from './firebase-config.js';
import * as L from './logic.js';
import {
  initializeApp, getAuth, connectAuthEmulator, signInWithEmailAndPassword,
  createUserWithEmailAndPassword, onAuthStateChanged, signOut,
  getFirestore, connectFirestoreEmulator, doc, collection, onSnapshot, setDoc,
  writeBatch, serverTimestamp, deleteField, query, orderBy, limit, addDoc, updateDoc,
} from './vendor/firebase.js';

// 부모님 계정은 이메일 대신 이 고정 주소 + 비밀번호로 만든다 (메일은 보내지 않음)
const PARENT_EMAIL = 'parent@example.com';

const $ = (id) => document.getElementById(id);

/** 안전하게 DOM 만들기 (사용자 입력은 항상 텍스트로만 들어감) */
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value' || (k in el && typeof v !== 'string')) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : String(kid));
  }
  return el;
}

function toast(msg, ms = 2600) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, ms);
}

// ---------------- 상태 ----------------

const state = {
  loaded: { plan: false, checks: false, parent: false, requests: false },
  planDays: {},
  checks: {},
  parentMeta: null,
  requests: [],
  user: null,
  view: 'day',
  date: null,
  today: L.todayKST(),
  draft: { upload: null, edits: {}, editor: null, note: '', info: '' },
  confirmKey: null,
};

const isParent = () => !!(state.user && state.parentMeta && state.parentMeta.uid === state.user.uid);
const planDates = () => Object.keys(state.planDays).sort();
const hasPlan = () => planDates().length > 0;
const pendingRequests = () => state.requests.filter((r) => r.status === 'pending');

// ---------------- Firebase ----------------

let auth, db, planRef, checksRef, parentRef, requestsCol;

function start() {
  if (!firebaseConfig) {
    $('loading').textContent = '';
    $('loading').append(
      h('b', null, 'Firebase 설정이 아직 안 됐어요.'),
      h('br'),
      'firebase-config.js에 설정값을 넣으면 앱이 동작해요.',
    );
    return;
  }
  const app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getFirestore(app);
  if (new URLSearchParams(location.search).has('emu')) {
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    connectFirestoreEmulator(db, '127.0.0.1', 8080);
  }
  planRef = doc(db, 'state', 'plan');
  checksRef = doc(db, 'state', 'checks');
  parentRef = doc(db, 'meta', 'parent');
  requestsCol = collection(db, 'requests');

  const fail = (err) => {
    console.error(err);
    $('loading').hidden = false;
    $('loading').textContent = '데이터를 불러오지 못했어요. 인터넷 연결을 확인하고 새로고침해 주세요.';
  };
  const opts = { serverTimestamps: 'estimate' };

  onSnapshot(planRef, (s) => {
    state.planDays = (s.exists() && s.data(opts).days) || {};
    state.loaded.plan = true;
    render();
  }, fail);
  onSnapshot(checksRef, (s) => {
    state.checks = (s.exists() && s.data(opts).c) || {};
    state.loaded.checks = true;
    render({ keepPlan: true });
  }, fail);
  onSnapshot(parentRef, (s) => {
    state.parentMeta = s.exists() ? s.data(opts) : null;
    state.loaded.parent = true;
    render();
  }, fail);
  onSnapshot(query(requestsCol, orderBy('createdAt', 'desc'), limit(60)), (s) => {
    state.requests = s.docs.map((d) => ({ id: d.id, ...d.data(opts) }));
    state.loaded.requests = true;
    render();
  }, fail);
  onAuthStateChanged(auth, (u) => {
    state.user = u;
    render();
  });

  setTimeout(() => {
    if (!Object.values(state.loaded).every(Boolean)) {
      $('loading').textContent = '연결이 느려요. 인터넷 연결을 확인하고 새로고침해 주세요.';
    }
  }, 10000);

  // 자정이 지나면 '오늘'을 바꾼다
  setInterval(() => {
    const t = L.todayKST();
    if (t !== state.today) { state.today = t; render({ keepPlan: true }); }
  }, 30000);
}

// ---------------- 렌더링 ----------------

function render({ keepPlan = false } = {}) {
  if (!Object.values(state.loaded).every(Boolean)) return;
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
  // 계획 탭에서 입력 중일 때는 다시 그리지 않는다 (입력 내용이 날아가지 않게)
  const typing = document.activeElement && $('planArea').contains(document.activeElement)
    && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
  if (!keepPlan && !typing) renderPlan();
  else if (typing) renderPlan.dirty = true;
  renderTabs();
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
  if (isParent()) {
    b.textContent = '부모님 모드';
    b.classList.add('parent');
  } else {
    b.textContent = '부모님 로그인';
    b.classList.remove('parent');
  }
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

function checkTimeLabel(date, ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const day = L.todayKST(d);
  const time = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
  return day === date ? time : `${Number(day.slice(5, 7))}/${Number(day.slice(8))} ${time}`;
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
        h('span', { class: 'text' }, t.t)),
      h('span', { class: 'time' }, done ? checkTimeLabel(date, dayChecks[t.id]) : ''),
    ];
    const cls = `task${done ? ' done' : ''}`;
    if (parent && !future) {
      list.append(h('li', null, h('button', {
        class: cls, type: 'button', 'aria-pressed': done ? 'true' : 'false',
        onclick: (e) => toggleCheck(date, t.id, !done, e.currentTarget),
      }, inner)));
    } else {
      list.append(h('li', { class: cls, 'aria-checked': done ? 'true' : 'false', role: 'checkbox', 'aria-disabled': 'true' }, inner));
    }
  }

  let note = '';
  if (future && tasks.length) note = '아직 오지 않은 날이라 체크할 수 없어요.';
  else if (parent && tasks.length) note = '한 항목을 누르면 체크돼요. 다시 누르면 취소돼요.';
  else if (!parent && tasks.length) note = '체크는 부모님만 할 수 있어요. 한 일은 카톡으로 보내 드리세요.';
  $('dayNote').textContent = note;
  view.dataset.date = date;
}

async function toggleCheck(date, id, on, btn) {
  if (!isParent()) return;
  if (date > L.todayKST()) { toast('아직 오지 않은 날이에요'); return; }
  btn.classList.add('pending');
  try {
    await setDoc(checksRef, { c: { [date]: { [id]: on ? Date.now() : deleteField() } } }, { merge: true });
  } catch (e) {
    console.error(e);
    toast('저장하지 못했어요. 인터넷 연결을 확인해 주세요.');
    btn.classList.remove('pending');
  }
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
  for (const v of ['day', 'history', 'plan']) $(`view-${v}`).hidden = v !== state.view;
  const n = pendingRequests().length;
  $('planBadge').hidden = n === 0;
  $('planBadge').textContent = String(n);
}

function setView(v) {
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
  return `${L.formatShort(dates[0])} ~ ${L.formatShort(dates[dates.length - 1])} · ${dates.length}일 · ${count}개 항목`;
}

function fullPlanDetails(days, label) {
  const dates = Object.keys(days).sort();
  const det = h('details', { class: 'more' }, h('summary', null, label));
  det.addEventListener('toggle', () => {
    if (!det.open || det.dataset.filled) return;
    det.dataset.filled = '1';
    det.append(h('div', { class: 'scroll' }, dates.map((d) =>
      h('div', { class: 'diff-day' }, h('h4', null, L.formatDate(d)), tasksList(days[d])))));
  }, { once: false });
  return det;
}

const STATUS = { pending: '승인 대기', approved: '승인됨', rejected: '거절됨', cancelled: '취소됨' };

function fmtTime(ts) {
  if (!ts || !ts.toDate) return '';
  return new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(ts.toDate());
}

function requestCard(req) {
  const parent = isParent();
  const pending = req.status === 'pending';
  const title = req.kind === 'initial' ? '진도표 확정 요청' : '계획 수정 요청';
  const card = h('div', { class: `card req ${req.status}` },
    h('div', { class: 'req-head' }, h('h3', null, title), h('span', { class: `pill ${req.status}` }, STATUS[req.status] || req.status)),
    h('div', { class: 'muted' }, `요청 ${fmtTime(req.createdAt)}${req.decidedAt ? ` · 처리 ${fmtTime(req.decidedAt)}` : ''}`),
    req.note ? h('div', { class: 'req-note' }, req.note) : null,
  );

  const days = req.days || {};
  if (req.kind === 'initial') {
    card.append(h('p', null, planSummary(days)));
    if (pending && hasPlan()) {
      card.append(h('div', { class: 'warn-box' }, '이미 확정된 진도표가 있어요. 승인하면 진도표 전체가 이 내용으로 바뀌어요.'));
    }
    card.append(fullPlanDetails(days, '날짜별 내용 보기'));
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
    const batch = writeBatch(db);
    if (status === 'approved') {
      if (req.kind === 'initial') {
        batch.set(planRef, { days: req.days, updatedAt: serverTimestamp() });
      } else {
        const patch = {};
        for (const [d, tasks] of Object.entries(req.days || {})) {
          patch[d] = tasks && tasks.length ? tasks : deleteField();
        }
        batch.set(planRef, { days: patch, updatedAt: serverTimestamp() }, { merge: true });
      }
    }
    batch.update(doc(db, 'requests', req.id), { status, decidedAt: serverTimestamp() });
    await batch.commit();
    toast(status === 'approved' ? '승인했어요. 진도표에 반영됐어요.' : '거절했어요.');
  } catch (e) {
    console.error(e);
    toast('처리하지 못했어요. 새로고침 후 다시 해 주세요.');
  }
}

async function cancelRequest(req) {
  try {
    await updateDoc(doc(db, 'requests', req.id), { status: 'cancelled', decidedAt: serverTimestamp() });
    toast('요청을 취소했어요.');
  } catch (e) {
    console.error(e);
    toast('취소하지 못했어요.');
  }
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
    await addDoc(requestsCol, {
      kind, days, note: state.draft.note.trim().slice(0, 500), status: 'pending', createdAt: serverTimestamp(),
    });
    state.draft = { upload: null, edits: {}, editor: null, note: '', info: '' };
    toast('부모님께 승인 요청을 보냈어요. 카톡으로도 알려 드리세요.', 3500);
  } catch (e) {
    console.error(e);
    toast('요청을 보내지 못했어요. 인터넷 연결을 확인해 주세요.');
  }
  renderPlan();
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
      onchange: (e) => { if (e.target.value) openEditor(e.target.value); },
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

  if (!parent) {
    area.append(h('div', { class: 'section-title' }, hasPlan() ? '계획 고치기' : '진도표'));
    if (hasPlan()) changeSection(area);
    else initialUploadSection(area);
  }

  if (hasPlan()) {
    area.append(h('div', { class: 'section-title' }, '확정된 진도표'),
      h('div', { class: 'card' }, h('p', { style: 'margin:0' }, planSummary(state.planDays)),
        fullPlanDetails(state.planDays, '전체 진도표 보기')));
  }

  if (done.length) {
    area.append(h('div', { class: 'section-title' }, '지난 요청'));
    done.forEach((r) => area.append(requestCard(r)));
  }

  if (parent) {
    area.append(h('div', { class: 'section-title' }, '부모님 계정'),
      h('div', { class: 'card' },
        h('p', { class: 'muted', style: 'margin-top:0' }, '이 폰에서는 로그인이 유지돼요. 학생이 이 폰을 쓰면 로그아웃해 주세요.'),
        h('button', { class: 'btn block', type: 'button', onclick: () => signOut(auth).then(() => toast('로그아웃했어요.')) }, '로그아웃')));
  }
}

// ---------------- 부모님 로그인 ----------------

const AUTH_ERRORS = {
  'auth/wrong-password': '비밀번호가 틀렸어요.',
  'auth/invalid-credential': '비밀번호가 틀렸어요.',
  'auth/invalid-login-credentials': '비밀번호가 틀렸어요.',
  'auth/user-not-found': '아직 부모님 비밀번호가 정해지지 않았어요.',
  'auth/too-many-requests': '너무 많이 시도했어요. 잠시 후 다시 해 주세요.',
  'auth/weak-password': '비밀번호는 6자 이상이어야 해요.',
  'auth/network-request-failed': '인터넷 연결을 확인해 주세요.',
  'auth/email-already-in-use': '이미 부모님 비밀번호가 정해져 있어요. 로그인해 주세요.',
};

function openLogin() {
  const setup = !state.parentMeta;
  $('loginTitle').textContent = setup ? '부모님 비밀번호 정하기' : '부모님 로그인';
  $('loginDesc').textContent = setup
    ? '처음 한 번만 정하면 돼요. 학생이 모르는 비밀번호로 6자 이상 정해 주세요. 이 비밀번호로만 체크와 승인을 할 수 있어요.'
    : `비밀번호를 정한 때: ${fmtTime(state.parentMeta.createdAt)} (부모님이 정한 게 아니라면 학생에게 확인해 주세요)`;
  $('pw2Wrap').hidden = !setup;
  $('pw2').required = setup;
  $('pw1').autocomplete = setup ? 'new-password' : 'current-password';
  $('loginSubmit').textContent = setup ? '비밀번호 정하기' : '로그인';
  $('loginError').textContent = '';
  $('pw1').value = $('pw2').value = '';
  $('loginDialog').showModal();
  setTimeout(() => $('pw1').focus(), 50);
}

async function submitLogin(e) {
  e.preventDefault();
  const setup = !state.parentMeta;
  const pw = $('pw1').value;
  const err = $('loginError');
  err.textContent = '';
  if (pw.length < 6) { err.textContent = '비밀번호는 6자 이상이어야 해요.'; return; }
  if (setup && pw !== $('pw2').value) { err.textContent = '두 비밀번호가 달라요.'; return; }
  $('loginSubmit').disabled = true;
  try {
    let cred;
    if (setup) cred = await createUserWithEmailAndPassword(auth, PARENT_EMAIL, pw);
    else cred = await signInWithEmailAndPassword(auth, PARENT_EMAIL, pw);
    if (!state.parentMeta) {
      // 처음 설정: 이 계정을 부모님 계정으로 등록 (한 번만 가능)
      await setDoc(parentRef, { uid: cred.user.uid, createdAt: serverTimestamp() });
    }
    $('loginDialog').close();
    toast(setup ? '비밀번호를 정했어요. 이제 체크할 수 있어요.' : '로그인했어요.');
  } catch (ex) {
    console.error(ex);
    err.textContent = AUTH_ERRORS[ex.code] || `문제가 생겼어요 (${ex.code || ex.message})`;
    if (ex.code === 'permission-denied') {
      err.textContent = '부모님 계정으로 등록할 수 없어요. 이미 다른 계정이 등록돼 있어요.';
      signOut(auth);
    }
  } finally {
    $('loginSubmit').disabled = false;
  }
}

// ---------------- 이벤트 ----------------

$('roleBtn').addEventListener('click', () => {
  if (isParent()) setView('plan');
  else openLogin();
});
$('loginForm').addEventListener('submit', submitLogin);
$('loginCancel').addEventListener('click', () => $('loginDialog').close());
$('prevDay').addEventListener('click', () => { state.date = L.addDays(state.date, -1); render({ keepPlan: true }); });
$('nextDay').addEventListener('click', () => { state.date = L.addDays(state.date, 1); render({ keepPlan: true }); });
$('goToday').addEventListener('click', () => { state.date = state.today; render({ keepPlan: true }); });
$('goYesterday').addEventListener('click', () => { state.date = L.addDays(state.today, -1); render({ keepPlan: true }); });
for (const t of document.querySelectorAll('.tab')) t.addEventListener('click', () => setView(t.dataset.view));
$('planArea').addEventListener('focusout', () => {
  setTimeout(() => {
    if (renderPlan.dirty && !$('planArea').contains(document.activeElement)) renderPlan();
  }, 0);
});

start();
