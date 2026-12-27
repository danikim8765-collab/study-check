// 오답 O/△/X 기록 화면 (오답 탭 + 할 일 화면의 책 항목)
// 부모님 체크와는 완전히 따로 움직인다: 다른 표(ox_*)에 저장하고, 부모님 모드에서는 볼 수만 있다.

import * as L from './logic.js';
import * as X from './ox.js';
import { morph } from './morph.js';
import { createTimerView } from './timer-view.js';

const QUEUE_KEY = 'studycheck.oxQueue';
const TIMER_KEY = 'studycheck.oxTimer';
const BOOK_KEY = 'studycheck.oxBook';        // 마지막으로 보던 책·과목 (다음에 들어올 때 그 책부터)
const MIN = 60000;
const TIMER_STALE = 120 * MIN;              // 켜 둔 채 잊어버린 타이머는 저절로 끈다
const BRUSHES = [
  { res: 'X', label: '틀림' },
  { res: 'T', label: '반만' },
  { res: 'S', label: '다시 맞힘' },
  { res: 'O', label: '맞음' },
  { res: '', label: '지우기' },
];
const newQ = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
const SECTION_PRESETS = [
  { label: 'STEP 1·2', value: ['STEP 1', 'STEP 2'] },
  { label: 'A·B·C', value: ['A', 'B', 'C'] },
  { label: '구분 없음', value: ['문제'] },
];

/**
 * ctx: { h, api, toast, isParent(), isStudent(), today(), rerender(), refresh(), bump(), goDay(date), openTab(),
 *        openStudentLogin(), studentLogout(), myName() }
 */
export function createOx(ctx) {
  const { h } = ctx;
  let raw = { books: [], steps: [], marks: [], keyed: [], modes: [] };
  let answers = null;          // 책 정답 (학생 로그인했을 때만) Map
  let keyed = new Map();       // 정답이 들어 있는 구분 'book/unit/step' → 정답 수
  const sentIds = new Set();   // 이 탭에서 저장을 끝낸 변경
  let queue = loadQueue();
  let idx = X.buildIndex(X.applyChanges(raw, queue));
  let saving = false;
  let saveError = '';
  let flushTimer = null;

  const ui = {
    screen: 'home',          // home | unit | review | days | edit
    series: X.allSeries()[0].id,
    subjects: {},            // 책마다 마지막으로 본 과목
    filter: '',              // 다시 보기·날짜별: '' = 전체, 아니면 책(시리즈) id
    unit: null,
    date: null,              // 기록하는 날 (null = 오늘. 오늘을 골랐어도 null로 둔다: 자정이 지나면 새 날짜로 기록되게)
    from: null,              // 할 일 화면에서 왔으면 그 날짜
    markSel: null,           // 표시 찍기: 고른 문제 { unit, step, num }
    fillTo: {},
    draft: null,             // 책 추가·고치기 중인 내용
    confirmDelete: false,
    mode: 'ans',             // 'ans' 내 답 넣기(정답이 있는 단원) | 'mark' 표시 찍기 | 'note' 코멘트
    sel: null,               // 답을 넣을 문제 { step, num }
    buf: '',                 // 단답형 입력 중인 숫자
    last: null,              // 방금 채점한 문제
    reveal: new Set(),       // 다시 볼 문제에서 정답을 펼친 문제
    noteSel: null,           // 코멘트를 보는 문제 { unit, step, num }
    noteDraft: {},           // 문제마다 쓰다 만 코멘트
    noteOpen: null,          // 다시 볼 문제에서 코멘트 쓰기를 펼친 문제
  };

  // ---------- 마지막으로 보던 책 ----------

  let savedBook = '';
  try {
    savedBook = localStorage.getItem(BOOK_KEY) || '';
    const { series, subjects } = JSON.parse(savedBook || '{}');
    if (series) ui.series = series; // 직접 추가한 책은 기록을 받아 온 뒤(setRaw)에야 목록에 생긴다
    Object.assign(ui.subjects, subjects);
  } catch { /* 처음부터 */ }
  function rememberBook() {
    const next = JSON.stringify({ series: ui.series, subjects: ui.subjects });
    if (next === savedBook) return;
    savedBook = next;
    try { localStorage.setItem(BOOK_KEY, next); } catch { /* 저장 불가: 메모리에만 */ }
  }

  // ---------- 저장 ----------

  // q: 변경마다 붙이는 이름표. 같은 기기에서 탭을 둘 열어도 서로의 저장 안 된 기록을 덮어쓰지 않게 한다
  function readQueue() {
    try { const list = JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]'); return Array.isArray(list) ? list.filter((c) => c && c.t) : []; } catch { return []; }
  }
  function loadQueue() {
    const list = readQueue().map((c) => (c.q ? c : { ...c, q: newQ() })); // 예전 버전이 남긴 기록에는 이름표가 없다
    if (list.length) try { localStorage.setItem(QUEUE_KEY, JSON.stringify(list)); } catch { /* 저장 불가 */ }
    return list;
  }
  function saveQueue() {
    const own = new Set(queue.map((c) => c.q));
    const others = readQueue().filter((c) => !own.has(c.q) && !sentIds.has(c.q)); // 다른 탭의 기록
    try { localStorage.setItem(QUEUE_KEY, JSON.stringify([...others, ...queue])); } catch { /* 저장 불가: 메모리에만 */ }
  }
  /** 지금 보낼 수 있는 변경. 부모님 계정이면 없고, 코멘트는 학생 계정일 때만 (그동안 버리지 않고 남겨 둔다) */
  const sendable = () => (ctx.isParent() ? [] : queue.filter((c) => c.t !== 'note' || ctx.isStudent()));
  function rebuild() { idx = X.buildIndex(X.applyChanges(raw, queue)); }

  function setRaw(ox) {
    raw = { books: [], steps: [], marks: [], keyed: [], modes: [], ...(ox || {}) };
    keyed = X.keyedSet(raw.keyed);
    X.setCustomSeries(raw.books);
    if (!X.seriesById(ui.series)) ui.series = X.allSeries()[0].id; // 지워진 책
    if (ui.filter && !X.seriesById(ui.filter)) ui.filter = '';
    rebuild();
    if (sendable().length && !saving) { clearTimeout(flushTimer); flushTimer = setTimeout(flush, 600); } // 로그인이 바뀌어서 이제 보낼 수 있게 된 것
  }

  function change(list) {
    if (!list.length) return;
    const at = Date.now();
    for (const c of list) queue.push({ ...c, at, q: newQ() });
    saveQueue();
    rebuild();
    saveError = '';
    ctx.rerender();
    clearTimeout(flushTimer);
    flushTimer = setTimeout(flush, 600);
  }

  async function flush() {
    clearTimeout(flushTimer);
    if (saving) return;
    const batch = sendable().slice(0, 600);
    if (!batch.length) return;
    saving = true;
    ctx.bump();
    const payload = (list) => ({ changes: list.map(({ at, q, ...c }) => ({ ...c, age: Math.max(0, Date.now() - (at || Date.now())) })) });
    const wrongAccount = (e) => e.code === 'parent_ox' || e.code === 'student_only'; // 지금 로그인한 계정으로는 못 보낼 뿐, 틀린 기록이 아니다
    const transient = (e) => e.status === 0 || e.status >= 500 || wrongAccount(e);
    const errorText = (e) => (wrongAccount(e) ? '' : '저장하지 못했어요. 인터넷이 연결되면 다시 저장할게요.');
    const drop = (list) => { // 보낸 것(저장됨 + 거절돼서 버린 것)만 뺀다
      for (const c of list) sentIds.add(c.q);
      queue = queue.filter((c) => !list.includes(c));
    };
    let retry = false;
    // 저장에 성공한 변경은 큐에서 빼기 전에 원본(raw)에 먼저 합친다. 안 그러면 다음 새로고침까지 방금 찍은 표시가 잠깐 사라지고,
    // 그 사이에 같은 칸을 또 찍으면 '새 기록'이 되어 푼 날·내 답이 덮어써진다
    const saved = (list) => { raw = X.applyChanges(raw, list); };
    try {
      await ctx.api('ox', payload(batch));
      saved(batch);
      drop(batch);
      saveError = '';
    } catch (e) {
      console.error(e);
      if (transient(e)) {
        saveError = errorText(e);
        retry = true;
      } else if (batch.length === 1) {
        // 서버가 거절한 기록은 버린다 (계속 막혀 있지 않게)
        drop(batch);
        ctx.toast(e.message || '기록을 저장하지 못했어요.');
      } else {
        // 서버는 묶음 전체를 한 번에 검사해서 한 건만 틀려도 전부 거절한다 → 한 건씩 보내서 거절된 것만 버린다
        let done = 0;
        let dropped = 0;
        let msg = '';
        for (const c of batch) {
          try {
            await ctx.api('ox', payload([c]));
            saved([c]);
          } catch (e2) {
            if (transient(e2)) {
              saveError = errorText(e2);
              retry = true;
              break;
            }
            dropped++;
            msg ||= e2.message;
          }
          done++;
        }
        drop(batch.slice(0, done)); // 못 보낸 나머지는 남겨서 다시 보낸다
        if (!retry) saveError = '';
        if (dropped) ctx.toast(`${dropped}건은 저장되지 않았어요. ${msg || ''}`.trim(), 3500);
      }
    }
    saveQueue();
    saving = false;
    ctx.bump();
    rebuild();
    ctx.rerender();
    await ctx.refresh();
    if (sendable().length) { clearTimeout(flushTimer); flushTimer = setTimeout(flush, retry ? 5000 : 0); }
  }

  window.addEventListener('online', () => flush());
  if (queue.length) setTimeout(flush, 1000);

  function setAnswers(rows) {
    answers = rows ? X.buildAnswers(rows) : null;
  }

  // ---------- 공통 조각 ----------

  const readOnly = () => ctx.isParent();
  const recDate = () => {
    const t = ctx.today();
    return ui.date && ui.date <= t ? ui.date : t;
  };
  const curSeries = () => X.seriesById(ui.series) || X.allSeries()[0];
  const curSubject = () => {
    const s = curSeries();
    const want = ui.subjects[s.id];
    return s.subjects.includes(want) ? want : s.subjects[0];
  };
  const curBook = () => X.bookId(curSeries().id, curSubject());
  const unitName = (b, u) => X.unitOf(b, u)?.name || '';
  const stepName = (b, s) => X.sectionsOf(b)[s - 1] || `구분 ${s}`;
  const markEl = (res, cls = '') => h('span', { class: `mk mk-${res} ${cls}` }, X.MARK[res]);

  function topBar(title, onBack, { badge = true } = {}) {
    return h('div', { class: 'ox-top' },
      h('button', { class: 'ox-back', type: 'button', 'aria-label': '뒤로', onclick: onBack }, '‹'),
      h('span', { class: 'ox-top-title' }, title),
      badge ? saveBadge() : null);
  }

  function saveBadge() {
    if (readOnly()) return h('span', { class: 'ox-save' });
    if (saveError) return h('button', { class: 'ox-save err', type: 'button', onclick: flush }, '저장 안 됨 · 다시');
    if (queue.length && !saving && !sendable().length) return h('span', { class: 'ox-save' }, '학생 로그인하면 저장'); // 코멘트만 남음
    if (queue.length || saving) return h('span', { class: 'ox-save' }, '저장 중…');
    return h('span', { class: 'ox-save ok' }, '저장됨');
  }

  function seg(items, current, onPick, cls = '') {
    return h('div', { class: `ox-seg ${cls}`, role: 'tablist' }, items.map((it) => h('button', {
      type: 'button', role: 'tab', class: it.id === current ? 'on' : '',
      'aria-selected': it.id === current ? 'true' : 'false',
      onclick: () => onPick(it.id),
    }, it.label)));
  }

  /** 가로로 밀리는 책 고르기 */
  function chips(items, current, onPick, extra = null) {
    return h('div', { class: 'ox-chips', role: 'tablist' },
      items.map((it) => h('button', {
        type: 'button', role: 'tab', class: `ox-chip${it.id === current ? ' on' : ''}`,
        'aria-selected': it.id === current ? 'true' : 'false',
        onclick: () => onPick(it.id),
      }, it.label)),
      extra);
  }

  const seriesItems = () => X.allSeries().map((s) => ({ id: s.id, label: s.name }));

  function go(screen, extra = {}) {
    Object.assign(ui, { screen, confirmDelete: false }, extra);
    ctx.rerender();
    window.scrollTo(0, 0);
  }

  function statRow(c) {
    return h('div', { class: 'ox-stats' },
      h('div', null, h('b', null, c.solved), h('span', null, '푼 문제')),
      h('div', null, h('b', { class: 'c-O' }, c.O), h('span', null, '○ 맞음')),
      h('div', null, h('b', { class: 'c-S' }, c.S), h('span', null, '★ 다시 맞힘')),
      h('div', null, h('b', { class: 'c-T' }, c.T), h('span', null, '△ 반만')),
      h('div', null, h('b', { class: 'c-X' }, c.X), h('span', null, '✕ 틀림')));
  }

  function listRow({ title, sub, right, onclick, cls = '' }) {
    return h('button', { class: `ox-row ${cls}`, type: 'button', onclick },
      h('span', { class: 'ox-row-main' }, h('span', { class: 'ox-row-title' }, title), sub ? h('span', { class: 'ox-row-sub' }, sub) : null),
      right != null ? h('span', { class: 'ox-row-right' }, right) : null,
      h('span', { class: 'ox-chev', 'aria-hidden': 'true' }, '›'));
  }

  function fromBanner() {
    if (!ui.from) return null;
    return h('div', { class: 'ox-banner' },
      h('span', null, `${L.formatDate(ui.from)} 할 일에서 왔어요`),
      h('button', { type: 'button', onclick: () => { const d = ui.from; ui.from = null; ui.date = null; ctx.goDay(d); } }, '할 일로 돌아가기'));
  }

  // ---------- 첫 화면 ----------

  function homeScreen() {
    const ser = curSeries();
    const sub = curSubject();
    const book = curBook();
    const info = X.bookInfo(book);
    const st = X.bookStats(idx, book);
    const review = X.reviewItems(idx, { series: ser.id }).length;
    const ro = readOnly();
    const addChip = ro ? null : h('button', { type: 'button', class: 'ox-chip add', onclick: () => openEditor(null) }, '+ 책 추가');

    const out = [
      fromBanner(),
      h('h1', { class: 'ox-h1' }, '오답 노트'),
      chips(seriesItems(), ser.id, (id) => { ui.series = id; ctx.rerender(); }, addChip),
    ];
    if (ser.subjects.length > 1) {
      out.push(seg(ser.subjects.map((id) => ({ id, label: X.subjectById(id).short })), sub,
        (id) => { ui.subjects[ser.id] = id; ctx.rerender(); }));
    }
    out.push(
      h('section', { class: 'ox-card' },
        h('div', { class: 'ox-card-head' },
          h('span', { class: 'ox-card-title' }, `${ser.name} ${X.subjectById(sub).name}`)),
        statRow(st),
        st.total ? h('div', { class: 'ox-progress' },
          h('div', { class: 'ox-bar' }, h('i', { style: `width:${Math.min(100, Math.round((st.solved * 100) / st.total))}%` })),
          h('span', null, `${st.total}문제 중 ${st.solved}문제 기록`)) : null),
      modeCard(book),
      h('section', { class: 'ox-card flush' },
        listRow({ title: '다시 볼 문제', sub: `${ser.name}에서 ✕·△·★로 남은 문제`, right: review ? `${review}문제` : h('span', { class: 'ox-muted' }, '없음'), onclick: () => go('review', { filter: ser.id }) }),
        listRow({ title: '날짜별 기록', sub: '언제 몇 문제 풀었는지', onclick: () => go('days', { filter: ser.id }) })),
      h('div', { class: 'ox-section' }, '단원'),
    );
    if (info.units.length) {
      out.push(h('section', { class: 'ox-card flush' }, info.units.map((u) => {
        const us = X.unitStats(idx, book, u.id);
        const parts = [us.total ? `${us.solved}/${us.total}` : '문제 수를 아직 안 적었어요'];
        if (us.X) parts.push(`✕ ${us.X}`);
        if (us.T) parts.push(`△ ${us.T}`);
        if (us.S) parts.push(`★ ${us.S}`);
        return listRow({
          title: u.name, sub: parts.join(' · '),
          right: us.total && us.solved === us.total ? '완료' : null,
          onclick: () => go('unit', { unit: u.id, sel: null, last: null, buf: '', mode: 'ans' }), // 단원을 열면 늘 '내 답 넣기'부터
        });
      })));
    } else if (ser.custom) {
      out.push(h('section', { class: 'ox-card ox-empty' },
        h('b', null, '단원을 아직 안 적었어요'),
        h('p', null, ro ? '학생이 단원을 적으면 여기에 보여요.' : '책 목차를 보고 단원을 적으면, 단원마다 문제 수를 넣어 번호를 깔 수 있어요.'),
        ro ? null : h('button', { class: 'ox-btn', type: 'button', style: 'margin-top:14px', onclick: () => openEditor(ser.id, sub) }, '단원 적기')));
    } else {
      out.push(h('section', { class: 'ox-card ox-empty' },
        h('b', null, '단원 목록을 준비하고 있어요'),
        h('p', null, `목차가 들어오면 여기에 단원이 생겨요. 그다음 단원마다 ${info.sections.join('·')} 문제 수를 적으면 번호가 깔려요.`)));
    }
    if (ser.custom && !ro) {
      out.push(h('section', { class: 'ox-card flush', style: 'margin-top:12px' },
        listRow({ title: '책 고치기', sub: '이름 · 과목 · 구분 · 단원', onclick: () => openEditor(ser.id, sub) })));
    }
    if (ro) {
      out.push(h('p', { class: 'ox-note' }, 'O/X는 학생이 직접 기록해요. 부모님 모드에서는 볼 수만 있어요.'));
    } else {
      out.push(h('div', { class: 'ox-section' }, '정답 자동 채점'));
      out.push(h('section', { class: 'ox-card ox-student' }, ctx.isStudent()
        ? [h('div', null, h('b', null, `${ctx.myName() || '학생'} 로그인됨`), h('p', null, '정답이 들어 있는 단원은 내 답을 넣으면 바로 채점돼요.')),
          h('button', { class: 'ox-btn gray small', type: 'button', onclick: () => ctx.studentLogout() }, '로그아웃')]
        : [h('div', null, h('b', null, '학생 계정 로그인'), h('p', null, '책 정답은 학생 계정으로 로그인한 폰에서만 보여요.')),
          h('button', { class: 'ox-btn small', type: 'button', onclick: () => ctx.openStudentLogin() }, '로그인')]));
    }
    return out;
  }

  /** 정답이 들어 있는 책이면 채점 방식 고르기 (책마다 따로) */
  function modeCard(book) {
    if (!bookKeyed(book)) return null;
    const mode = X.bookMode(idx, book);
    if (readOnly()) {
      return h('p', { class: 'ox-note ox-mode-ro' }, `채점 방식: ${mode === 'auto' ? '학생이 답을 넣으면 자동 채점' : '○✕만 찍기'}`);
    }
    return h('section', { class: 'ox-card ox-mode' },
      h('div', { class: 'ox-label' }, '채점 방식'),
      seg([{ id: 'auto', label: '내 답 넣어 채점' }, { id: 'ox', label: '○✕만 찍기' }], mode,
        (id) => { if (id !== mode) change([{ t: 'mode', book, mode: id }]); }),
      h('p', { class: 'ox-hint' }, mode === 'auto'
        ? '이 책은 정답이 들어 있어요. 번호를 누르고 내 답을 넣으면 바로 채점돼요.'
        : '정답 없이 맞았는지 틀렸는지만 찍어요. 언제든 바꿀 수 있어요.'));
  }

  // ---------- 단원: 번호 칸에 찍기 ----------

  // 번호를 먼저 고르고, 아래에서 표시를 누른다 → 저장하고 다음 번호로
  const markSel = () => (ui.markSel && ui.markSel.unit === ui.unit ? ui.markSel : null);

  function selectMark(s, n) {
    ui.markSel = { unit: ui.unit, step: s, num: n };
    ctx.rerender();
  }

  function applyMark(b, u, res) {
    if (readOnly()) return;
    const sel = markSel();
    if (!sel) { ctx.toast('번호를 먼저 눌러요.'); return; }
    const { step: s, num: n } = sel;
    const p = X.problem(idx, b, u, s, n);
    if (!res) {
      if (!p) return;
      if (p.tries.length > 1 && !window.confirm(`${n}번은 다시 본 기록이 있어요. 지우면 그 기록도 같이 지워져요. 지울까요?`)) return;
      change([{ t: 'mark', book: b, unit: u, step: s, num: n, round: 0, res: null }]);
      return;
    }
    const next = nextCell(b, u, s, n, { all: true });
    ui.markSel = next ? { unit: u, ...next } : sel; // 마지막 번호면 그대로
    change([{ t: 'mark', book: b, unit: u, step: s, num: n, round: 0, res, date: p ? p.tries[0].date : recDate(), ans: p ? p.tries[0].ans : null }]);
  }

  // ---------- 문제 타이머: 한 문제에 너무 오래 붙잡혀 있지 않게 (이 폰에만 저장) ----------

  // key: 지금 재는 문제, base: 멈추기 전까지 쓴 시간, since: 다시 재기 시작한 때(null = 멈춤), ext: 더 받은 시간
  // spent: 풀다 말고 다른 번호로 옮긴 문제에 쓴 시간 (돌아오면 이어서 잰다)
  // limit·extra: 지금 재는 문제의 시간과 한 번 더 받을 때의 시간(분)
  // times: 학생이 바꾼 시간 { '책/구분': { limit, extra, every } }. 안 바꿨으면 책에 정해 둔 걸 쓴다. every: 몇 문제마다 답을 넣나
  // batch: 풀었지만 아직 답을 안 넣은 문제 [{ step, num }]
  // mode: 시작할 때의 입력 방식 ('ans' 내 답 | 'mark' 표시). 새로고침해도 같은 방식으로 이어 간다
  // ask: 답을 넣는 중 { at: '책/단원/', items, i, given: { 'step/num': 답 }, buf, next, off, back } (이때는 시간이 안 간다)
  const timer = { on: false, limit: 10, key: null, base: 0, since: null, ext: 0, paused: false, spent: {}, extra: 5, times: {}, batch: [], ask: null, mode: null };
  let timerRang = false;
  let slideDir = 1;       // 화면을 넘기는 쪽 (1 다음, -1 앞)
  let timerFresh = false; // 처음 푸는 문제로 막 넘어왔나 (첨벙)
  let timerQuiet = false; // 답을 막 넣고 넘어왔나 (첨벙 없이 숫자를 바로 보여 준다: 답마다 숫자가 사라지면 깜빡여 보인다)
  let wakeLock = null;
  try { Object.assign(timer, JSON.parse(localStorage.getItem(TIMER_KEY) || '{}')); } catch { /* 처음부터 */ }
  if (!X.TIMER_LIMITS.includes(timer.limit)) timer.limit = 10;
  if (!X.TIMER_EXTRAS.includes(timer.extra)) timer.extra = 5;
  if (!timer.times || typeof timer.times !== 'object') timer.times = {};

  const timerUsed = () => timer.base + (timer.since ? Math.max(0, Date.now() - timer.since) : 0);
  const timerLeft = () => timer.limit * MIN + timer.ext - timerUsed();
  const timerOver = () => timer.on && !!timer.key && !timer.ask && timerLeft() <= 0;
  const timerText = (left = timerLeft()) => {
    const sec = Math.max(0, Math.ceil(left / 1000)); // 다 되면 0:00에서 멈춘다 (넘긴 시간은 안 보여준다)
    return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  };
  const timerRatio = () => Math.min(1, Math.max(0, timerLeft() / (timer.limit * MIN + timer.ext)));
  function saveTimer() {
    try { localStorage.setItem(TIMER_KEY, JSON.stringify(timer)); } catch { /* 저장 불가: 메모리에만 */ }
  }

  /** 재는 동안은 화면이 저절로 꺼지지 않게 (안 되는 폰은 그냥 넘어간다) */
  async function keepAwake() {
    const want = () => timer.on && !!timer.since && document.visibilityState === 'visible';
    try {
      if (want() && !wakeLock && navigator.wakeLock) {
        const lock = await navigator.wakeLock.request('screen');
        if (wakeLock || !want()) { lock.release(); return; }
        wakeLock = lock;
        lock.addEventListener('release', () => { if (wakeLock === lock) wakeLock = null; });
      } else if (!want() && wakeLock) {
        const lock = wakeLock;
        wakeLock = null;
        await lock.release();
      }
    } catch { /* 배터리 절약 모드 등 */ }
  }

  function setTimer(patch) {
    Object.assign(timer, patch);
    timerRang = timerOver();
    saveTimer();
    keepAwake();
  }
  const timerOff = () => setTimer({ on: false, key: null, base: 0, since: null, ext: 0, paused: false, spent: {}, batch: [], ask: null, mode: null });
  /** 타이머가 재고 있는(또는 답을 기다리는) 단원의 앞부분 */
  const timerAt = () => timer.key || timer.ask?.at || '';

  /** 이 책 이 구분에서 한 문제에 쓸 시간과 답 넣는 기준 */
  function timeFor(b, step) {
    const [limit, extra, every] = X.timeOf(b, step);
    return { limit, extra, every, ...timer.times[`${b}/${step}`] };
  }
  /** 바꾼 시간은 그 책 그 구분에만 남긴다. patch: { limit }·{ extra }·{ every } 중 하나 */
  function setTime(b, step, patch) {
    const k = `${b}/${step}`;
    setTimer({ ...(patch.limit ? patch : {}), times: { ...timer.times, [k]: { ...timer.times[k], ...patch } } });
  }

  /** 고른 문제가 바뀌었으면 그 문제로 옮겨 잰다 */
  function timerFollow(b, u, sel) {
    const key = nkey(b, u, sel.step, sel.num);
    if (!timer.on || key === timer.key) return;
    const spent = { ...timer.spent };
    if (timer.key) spent[timer.key] = { base: timerUsed(), ext: timer.ext };
    timerFresh = !spent[key];
    const to = spent[key] || { base: 0, ext: 0 };
    const { limit, extra } = timeFor(b, sel.step);
    setTimer({ key, limit, extra, base: to.base, ext: to.ext, since: timer.paused ? null : Date.now(), spent });
  }

  function timerTick() {
    if (!timer.on) return;
    if (timer.since && Date.now() - timer.since > TIMER_STALE) { timerOff(); ctx.rerender(); return; }
    if (timerView.visible) timerView.tick(timerText(), timerRatio());
    if (timerOver() && !timerRang) {
      timerRang = true;
      navigator.vibrate?.([200, 100, 200]);
      ctx.rerender();
    }
  }
  const timerView = createTimerView(h, { tap: timerTap, double: timerDouble, swipe: timerSwipe, peek: timerPeek });
  timerRang = timerOver();
  setInterval(timerTick, 1000);
  document.addEventListener('visibilitychange', () => { timerTick(); keepAwake(); });
  keepAwake();

  const cellKey = (c) => `${c.step}/${c.num}`;
  const timerSel = (b, u) => (ansMode(b, u) ? ui.sel : markSel());
  function setTimerSel(b, u, c) {
    if (ansMode(b, u)) { ui.sel = c; ui.buf = ''; ui.last = null; } else if (c) ui.markSel = { unit: u, ...c };
  }
  /** 이 문제를 다 풀면 답을 넣을 차례인가 (한 문제마다, 또는 다섯 문제를 채웠거나 구분이 끝났을 때) */
  function askDue(b, sel, next) {
    const waiting = timer.batch.filter((c) => cellKey(c) !== cellKey(sel)).length + 1;
    return waiting >= timeFor(b, sel.step).every || !next || next.step !== sel.step;
  }
  const timerNext = (b, u, sel) => nextCell(b, u, sel.step, sel.num, { all: !ansMode(b, u) });

  /** 시작을 누르면 재게 될 문제: 고른 문제, 없으면 아직 안 푼 첫 문제 (코멘트를 보고 있었으면 답 넣기로 돌아가서) */
  function timerCell(b, u) {
    const ans = canAnswer(b, u) && ui.mode !== 'mark';
    const sel = ans ? ui.sel : markSel();
    if (sel) return sel;
    const s = X.stepNos(b).find((x) => (!ans || isKeyed(b, u, x)) && X.stepInfo(idx, b, u, x).count);
    return firstOpen(b, u, { all: !ans }) || (s == null ? null : { step: s, num: X.stepInfo(idx, b, u, s).start });
  }

  function timerStart(b, u) {
    document.activeElement?.blur?.();
    if (noteMode()) ui.mode = 'ans';
    const c = timerCell(b, u);
    if (!c) { ctx.toast('문제 수를 먼저 적어 주세요.'); return; }
    if (!timerSel(b, u)) setTimerSel(b, u, c);
    setTimer({ on: true, mode: ui.mode });
    ctx.rerender();
  }

  // 한 번 터치: 멈춤·계속. 두 번 터치: 첫 터치가 바꾼 걸 되돌리고 시간을 더 받는다
  function timerPause() {
    if (!timer.key || timer.ask) return;
    setTimer(timer.paused ? { paused: false, since: Date.now() } : { paused: true, base: timerUsed(), since: null });
    ctx.rerender();
  }
  let tapSkipped = false;
  function timerTap() {
    tapSkipped = performance.now() - lastPut.at < BOUNCE; // 답 버튼을 두 번 누른 것의 두 번째
    if (!tapSkipped) timerPause();
  }
  function timerDouble() {
    if (!tapSkipped) timerPause();
    timerExtend();
  }
  function timerExtend() {
    if (!timer.key || timer.ext) return;
    const over = timerOver();
    setTimer({
      ext: Math.max(0, timerUsed() - timer.limit * MIN) + timer.extra * MIN,
      ...(over && timer.paused ? { paused: false, since: Date.now() } : {}),
    });
    ctx.rerender();
  }

  /** 옆으로 밀면 무슨 일이 일어나나 (1 = 다 풀었어요, -1 = 앞으로). 갈 데가 없으면 null */
  function swipePlan(dir) {
    const b = curBook();
    const u = ui.unit;
    const sel = timerSel(b, u);
    if (!sel || !timer.key) return null;
    // 잘못 밀어서 답 화면이 나왔을 때: 아직 아무 답도 안 넣었으면 풀던 문제로 돌아간다
    if (timer.ask) return dir < 0 && timer.ask.back && !Object.keys(timer.ask.given).length ? { back: true, to: sel } : null;
    if (dir < 0) {
      const to = prevCell(b, u, sel.step, sel.num, { all: !ansMode(b, u) });
      return to && { to };
    }
    const next = timerNext(b, u, sel);
    const batch = [...timer.batch.filter((c) => cellKey(c) !== cellKey(sel)), { step: sel.step, num: sel.num }];
    return { to: next, batch, ask: askDue(b, sel, next) };
  }
  function timerSwipe(dir) {
    const plan = swipePlan(dir);
    if (!plan) return;
    slideDir = dir;
    if (plan.back) {
      setTimer({ ask: null, since: Date.now(), batch: timer.batch.filter((c) => cellKey(c) !== cellKey(plan.to)) });
    } else {
      if (plan.batch) setTimer({ batch: plan.batch, ...(timer.paused ? { paused: false, since: null } : {}) }); // 멈춘 채로 밀어도 다음 문제는 바로 잰다
      if (plan.ask) { timerAsk(plan.batch, plan.to, { back: true }); return; }
      setTimerSel(curBook(), ui.unit, plan.to);
    }
    ctx.rerender();
  }
  /** 미는 동안 옆에 보일 화면 */
  function timerPeek(dir) {
    const plan = swipePlan(dir);
    if (!plan) return null;
    const b = curBook();
    const u = ui.unit;
    if (plan.ask) {
      const items = askItems(plan.batch);
      return { where: timerWhere(b, u, items[0].step), sheet: askSheet(b, u, { items, i: 0, given: {}, buf: '' }) };
    }
    const { step, num } = plan.to;
    const was = plan.back ? { base: timer.base, ext: timer.ext } : timer.spent[nkey(b, u, step, num)];
    const all = timeFor(b, step).limit * MIN + (was?.ext || 0);
    const left = Math.max(0, all - (was?.base || 0));
    return { num, where: timerWhere(b, u, step), text: timerText(left), ratio: left / all, over: !left, fresh: !was };
  }

  const askItems = (cells) => cells.map(({ step, num }) => ({ step, num })).sort((p, q) => p.step - q.step || p.num - q.num);
  /** 답 넣는 화면으로 넘어간다. off: 넣고 나면 타이머를 끈다, back: 오른쪽으로 밀면 풀던 문제로 돌아간다 */
  function timerAsk(cells, next, { off = false, back = false } = {}) {
    setTimer({ base: timerUsed(), since: null, ask: { at: `${curBook()}/${ui.unit}/`, items: askItems(cells), i: 0, given: {}, buf: '', next, off, back } });
    ctx.rerender();
  }
  const setAsk = (patch) => { setTimer({ ask: { ...timer.ask, ...patch } }); ctx.rerender(); };
  /** 새로고침한 직후라 정답을 아직 못 받았나. 이때 표시(○✕)를 받으면 나중에 답으로 잘못 채점된다 */
  const answersPending = (b, u, s) => !answers && !readOnly() && ctx.isStudent() && ui.mode === 'ans' && X.bookMode(idx, b) === 'auto' && isKeyed(b, u, s);
  const askKind = (b, u, c) => (answersPending(b, u, c.step) ? 'wait' : (ansMode(b, u) && X.answerOf(answers, b, u, c.step, c.num)?.kind) || 'mark');

  /** 답(또는 표시) 하나를 받는다. 다 채우면 바로 기록하고 다음 문제로 (맞았는지는 타이머를 끈 뒤에 본다) */
  function askPut(v) {
    const a = timer.ask;
    const given = { ...a.given, [cellKey(a.items[a.i])]: v };
    const n = a.items.length;
    const i = Array.from({ length: n }, (_, k) => (a.i + 1 + k) % n).find((k) => given[cellKey(a.items[k])] == null);
    if (i == null) { timer.ask = { ...a, given }; askDone(); } else setAsk({ given, i, buf: '' });
  }
  function askPress(k) {
    const a = timer.ask;
    const kind = askKind(curBook(), ui.unit, a.items[a.i]);
    if (kind === 'c') { if (/^[1-5]$/.test(k)) askPut(k); return; }
    if (kind !== 'n') return;
    if (k === 'ok') { if (X.ANS_RE.test(a.buf)) askPut(X.normAnswer(a.buf)); } else setAsk({ buf: typeKey(a.buf, k) });
  }
  /** 넣은 만큼 기록하고 다음 문제로. 안 넣은 문제는 빈칸으로 남는다 */
  function askDone() {
    const b = curBook();
    const u = ui.unit;
    const { items, given, next, off } = timer.ask;
    const spent = { ...timer.spent };
    const list = [];
    for (const c of items) {
      const v = given[cellKey(c)];
      if (v == null) continue;
      const p = X.problem(idx, b, u, c.step, c.num);
      const byAnswer = askKind(b, u, c) !== 'mark';
      if (byAnswer ? !X.ANS_RE.test(v) : !X.RESULTS.includes(v)) continue; // 답 칸에 표시가(또는 거꾸로) 들어 있으면 채점하지 않고 빈칸으로 둔다
      delete spent[nkey(b, u, c.step, c.num)];
      list.push({
        t: 'mark', book: b, unit: u, step: c.step, num: c.num, round: 0,
        res: byAnswer ? X.grade(X.answerOf(answers, b, u, c.step, c.num), v, p ? p.tries[0].res : null) : v,
        date: p ? p.tries[0].date : recDate(),
        ans: byAnswer ? v : p ? p.tries[0].ans : null,
        ...(byAnswer ? { auto: true } : {}),
      });
    }
    timerQuiet = true;
    timerLeave(b, u, off ? null : next, { spent, batch: [] });
    if (list.length) change(list); else ctx.rerender();
  }

  /** 지금 문제를 끝내고 다음 문제로. 다음이 없으면 끈다 */
  function timerLeave(b, u, next, patch = {}) {
    if (next) setTimer({ key: null, base: 0, ext: 0, since: null, paused: false, ask: null, ...patch });
    else timerOff();
    setTimerSel(b, u, next);
  }

  /** 끄기. 풀고 답을 안 넣은 문제가 있으면 그것부터 넣는다 */
  function timerStop() {
    if (timer.batch.length) { timerAsk(timer.batch, null, { off: true }); return; }
    timerOff();
    ctx.rerender();
  }

  /** 시간이 다 된 문제 넘기기: 아직 기록이 없으면 △(풀다 말았음)로 남겨서 '다시 볼 문제'에 담는다 */
  function timerSkip() {
    const b = curBook();
    const u = ui.unit;
    const sel = timerSel(b, u);
    if (!sel) return;
    const { step, num } = sel;
    const p = X.problem(idx, b, u, step, num);
    const next = timerNext(b, u, sel);
    const batch = timer.batch.filter((c) => cellKey(c) !== cellKey(sel));
    const spent = { ...timer.spent };
    delete spent[nkey(b, u, step, num)];
    if (batch.length && (!next || next.step !== step)) {
      setTimer({ key: null, base: 0, ext: 0, since: null, paused: false, spent, batch });
      timerAsk(batch, next);
    } else timerLeave(b, u, next, { spent, batch });
    if (p) { ctx.rerender(); return; }
    const c = { t: 'mark', book: b, unit: u, step, num, round: 0, res: 'T', date: recDate() };
    change([c]);
    ctx.toast(`${num}번 △`, 4000, { label: '되돌리기', fn: () => change([{ ...c, res: null }]) });
  }

  /** 시간과 답 넣는 기준을 고르는 칸. set: 바뀐 것만 { limit }·{ extra }·{ every }로 받는다 */
  function timePicks({ limit, extra, every }, set, of = '') {
    const pick = (label, cls, list, value, key, unit = '분') => {
      const el = h('select', {
        class: cls, 'aria-label': of + label,
        onchange: (e) => { e.target.blur(); set({ [key]: Number(e.target.value) }); ctx.rerender(); }, // 커서가 남아 있으면 다른 STEP을 골라도 숫자가 안 바뀐다
      }, list.map((m) => h('option', { value: String(m), selected: m === value }, `${m}${unit}`)));
      el.value = String(value);
      return el;
    };
    return [
      h('label', null, '한 문제', pick('한 문제에 쓸 시간', 'ox-timer-limit', X.TIMER_LIMITS, limit, 'limit')),
      h('label', null, '더 하기', pick('더 받을 시간', 'ox-timer-extra', X.TIMER_EXTRAS, extra, 'extra')),
      h('label', null, '답', pick('몇 문제마다 답을 넣을지', 'ox-timer-every', X.TIMER_EVERY, every, 'every', '개씩')),
    ];
  }

  /** 단원 화면 아래 입력판 맨 위: 시작. 시간은 고른 문제의 구분에 맞춰 바뀐다 */
  function timerBar(b, u) {
    const step = timerCell(b, u)?.step || X.stepNos(b)[0];
    return h('div', { class: 'ox-timer' },
      timePicks(timeFor(b, step), (patch) => setTime(b, step, patch)),
      h('button', { type: 'button', class: 'ox-timer-btn go', onclick: () => timerStart(b, u) }, '시작'));
  }

  /** 답 넣는 화면 */
  function askSheet(b, u, a) {
    const cur = a.items[a.i];
    const kind = askKind(b, u, cur);
    const many = a.items.length > 1;
    const filled = Object.keys(a.given).length;
    const press = (k, e) => padPress(e, askCell, () => askPress(k));
    const pad = kind === 'wait' ? h('p', { class: 'ox-pad-none' }, '정답을 불러오고 있어요…') : kind === 'c' ? choiceKeys(press)
      : kind === 'n' ? numberKeys(a.buf, press)
        : h('div', { class: 'ox-brushbar four', role: 'group', 'aria-label': '찍을 표시' }, BRUSHES.filter((x) => x.res).map((x) => h('button', {
          type: 'button', class: `ox-brush b-${x.res}`, onclick: (e) => { askPut(x.res); putAt(e); }, // 표시는 같은 걸 빠르게 이어 누르기도 해서 막지 않는다
        }, h('span', { class: 'ox-brush-mk' }, X.MARK[x.res]), h('span', null, x.label))));
    return h('div', { class: 'tm-ask' },
      h('div', { class: 'tm-ask-main' },
        many
          ? h('div', { class: 'tm-chips' }, a.items.map((c, i) => h('button', {
            type: 'button', class: `tm-chip${i === a.i ? ' on' : ''}${a.given[cellKey(c)] != null ? ' done' : ''}`,
            'aria-label': `${c.num}번${a.given[cellKey(c)] != null ? ' 넣음' : ''}`, onclick: () => setAsk({ i, buf: '' }),
          }, c.num)))
          : null,
        h('b', { class: 'tm-ask-no' }, `${cur.num}번`)),
      h('div', { class: 'tm-ask-pad' }, pad,
        h('button', { type: 'button', class: 'tm-later', disabled: kind === 'wait' && filled > 0, onclick: askDone }, filled ? '여기까지' : '나중에')));
  }

  /** 지금 푸는 곳을 짧게: '수분감 대수 주제6 STEP 1', '드릴 제로 1 Ch.5' */
  function timerWhere(b, u, s) {
    const { series } = X.bookInfo(b);
    const unit = unitName(b, u);
    return [
      series.subjects.length > 1 ? X.bookLabel(b) : series.name,
      /^(주제|Ch\.|Theme)\s*\d+/i.exec(unit)?.[0] || unit,
      X.stepNos(b).length > 1 ? stepName(b, s) : '',
    ].filter(Boolean).join(' ');
  }

  /** 전체 화면 타이머를 지금 상태에 맞춘다 (화면을 다시 그릴 때마다) */
  function timerSync() {
    const b = curBook();
    const u = ui.unit;
    const here = timer.on && ui.screen === 'unit' && !readOnly() && !document.getElementById('view-ox')?.hidden && !!X.unitOf(b, u);
    if (!here) { timerView.hide(); return; }
    const at = `${b}/${u}/`;
    if ((timer.key || timer.ask) && !timerAt().startsWith(at)) setTimer({ batch: [], ask: null, mode: ui.mode }); // 새로고침하고 다른 단원을 열었을 때: 그 단원의 답을 여기에 받지 않는다
    const sel = timerSel(b, u);
    if (!timer.ask && !sel) { timerOff(); timerView.hide(); return; }
    if (!timer.ask) timerFollow(b, u, sel);
    const a = timer.ask;
    const over = timerOver();
    const recorded = !a && !!X.problem(idx, b, u, sel.step, sel.num);
    const splash = timerFresh && !timerQuiet && !over && !a;
    timerFresh = timerQuiet = false;
    const pill = (label, onclick, cls = '') => h('button', { type: 'button', class: `tm-pill ${cls}`, onclick }, label);
    const limit = h('select', {
      class: 'tm-limit', 'aria-label': '시간 변경', onchange: (e) => { setTime(b, sel.step, { limit: Number(e.target.value) }); ctx.rerender(); },
    }, X.TIMER_LIMITS.map((m) => h('option', { value: String(m), selected: m === timer.limit }, `${m}분`)));
    limit.value = String(timer.limit);
    timerView.show({
      key: a ? 'ask' : timer.key,
      num: (a ? a.items[a.i] : sel).num,
      where: timerWhere(b, u, (a ? a.items[a.i] : sel).step),
      text: timerText(),
      ratio: timerRatio(),
      paused: timer.paused,
      over,
      asking: !!a,
      dir: slideDir,
      splash,
      acts: a ? [] : over
        ? [timer.ext ? null : pill(`+${timer.extra}분`, timerExtend, 'more'), pill(recorded ? '넘어가기' : '△ 넘어가기', timerSkip, 'go')]
        : timer.paused ? [h('span', { class: 'tm-pill' }, '시간 변경', limit), pill('끄기', timerStop)] : [],
      sheet: a ? askSheet(b, u, a) : null,
    });
    slideDir = 1;
  }

  // ---------- 정답 자동 채점 ----------

  const isKeyed = (b, u, s) => keyed.has(`${b}/${u}/${s}`);
  const unitKeyed = (b, u) => X.stepNos(b).some((s) => isKeyed(b, u, s));
  const bookKeyed = (b) => [...keyed.keys()].some((k) => k.startsWith(`${b}/`));
  /** 이 단원에서 정답 자동 채점을 쓰나 (책 채점 방식이 '내 답 넣어 채점' + 정답이 있음) */
  const autoGrade = (b, u) => X.bookMode(idx, b) === 'auto' && unitKeyed(b, u);
  /** 이 단원에서 내 답 넣기를 쓸 수 있나 (자동 채점 + 학생 로그인 + 정답을 받아 둠) */
  const canAnswer = (b, u) => !readOnly() && ctx.isStudent() && !!answers && autoGrade(b, u);
  const ansMode = (b, u) => canAnswer(b, u) && ui.mode === 'ans';
  const noteMode = () => !readOnly() && ui.mode === 'note';
  /** 코멘트를 보고 있는 문제 (이 단원 것만) */
  const noteSel = () => (ui.noteSel && ui.noteSel.unit === ui.unit ? ui.noteSel : null);

  function selectCell(s, n) {
    ui.sel = { step: s, num: n };
    ui.buf = '';
    lastPut.at = -1e9;
    ctx.rerender();
  }

  /** 다음 문제로: 같은 구분의 다음 번호, 없으면 다음 구분의 첫 번호 (all: 정답 없는 구분도) */
  function nextCell(b, u, s, n, { all = false } = {}) {
    const steps = X.stepNos(b);
    for (let i = steps.indexOf(s); i < steps.length; i++) {
      const st = steps[i];
      if (!all && !isKeyed(b, u, st)) continue;
      const nums = X.stepNums(X.stepInfo(idx, b, u, st));
      const next = st === s ? nums.find((x) => x > n) : nums[0];
      if (next != null) return { step: st, num: next };
    }
    return null;
  }

  function prevCell(b, u, s, n, { all = false } = {}) {
    const steps = X.stepNos(b);
    for (let i = steps.indexOf(s); i >= 0; i--) {
      const st = steps[i];
      if (!all && !isKeyed(b, u, st)) continue;
      const nums = X.stepNums(X.stepInfo(idx, b, u, st));
      const prev = nums.filter((x) => st !== s || x < n).pop();
      if (prev != null) return { step: st, num: prev };
    }
    return null;
  }

  function firstOpen(b, u, { all = false } = {}) {
    for (const s of X.stepNos(b)) {
      if (!all && !isKeyed(b, u, s)) continue;
      const n = X.stepNums(X.stepInfo(idx, b, u, s)).find((x) => !X.problem(idx, b, u, s, x));
      if (n != null) return { step: s, num: n };
    }
    return null;
  }

  function submitAnswer(b, u, given) {
    const sel = ui.sel;
    if (!sel) return;
    const key = X.answerOf(answers, b, u, sel.step, sel.num);
    if (!key) return;
    const g = X.normAnswer(given);
    if (!X.ANS_RE.test(g)) return;
    const p = X.problem(idx, b, u, sel.step, sel.num);
    const res = X.grade(key, g, p ? p.tries[0].res : null); // 틀렸던 문제를 다시 맞히면 ★
    ui.last = { step: sel.step, num: sel.num, res, given: g, key };
    ui.sel = nextCell(b, u, sel.step, sel.num);
    ui.buf = '';
    change([{ t: 'mark', book: b, unit: u, step: sel.step, num: sel.num, round: 0, res, date: p ? p.tries[0].date : recDate(), ans: g, auto: true }]);
  }

  function keyPress(b, u, k) {
    if (!ui.sel) return;
    const key = X.answerOf(answers, b, u, ui.sel.step, ui.sel.num);
    if (!key) return;
    if (key.kind === 'c') { if (/^[1-5]$/.test(k)) submitAnswer(b, u, k); return; }
    if (k === 'ok') { if (X.ANS_RE.test(ui.buf)) submitAnswer(b, u, ui.buf); return; }
    ui.buf = typeKey(ui.buf, k);
    ctx.rerender();
  }

  // 손가락이 두 번 닿은 것: 첫 번째에 이미 다음 문제로 넘어갔으니, 두 번째가 그 문제의 답으로 들어가지 않게 한다.
  // 같은 자리를 바로 다시 누른 것만 막는다 (다른 버튼을 빨리 누른 것까지 막으면 숫자가 빠져서 틀리게 채점된다)
  const BOUNCE = 250;
  let lastPut = { x: 0, y: 0, at: -1e9 };
  /** e: 누른 이벤트, where(): 지금 답을 넣는 칸, run(): 누른 대로 하기 */
  function padPress(e, where, run) {
    if (bounced(e)) return;
    lastPut.at = -1e9; // 사이에 다른 걸 눌렀으면 두 번 누른 게 아니다
    const before = where();
    run();
    if (where() !== before) putAt(e);
  }
  // 키보드로 누른 버튼(detail 0)은 자리가 없어서 보지 않는다
  const bounced = (e) => e.detail > 0 && performance.now() - lastPut.at < BOUNCE && Math.hypot(e.clientX - lastPut.x, e.clientY - lastPut.y) < 24;
  function putAt(e) { if (e.detail > 0) lastPut = { x: e.clientX, y: e.clientY, at: performance.now() }; }
  const askCell = () => timer.ask && cellKey(timer.ask.items[timer.ask.i]);
  const selCell = () => ui.sel && cellKey(ui.sel);

  /** 단답형에 한 글자 넣거나 지우기 */
  function typeKey(buf, k) {
    if (k === 'del') return buf.slice(0, -1);
    if (k === '.') return buf && !buf.includes('.') ? `${buf}.` : buf;                                  // 소수점은 숫자 뒤에 한 번만
    return /^[0-9]$/.test(k) && /^[0-9]{0,4}(\.[0-9]{0,2})?$/.test(buf + k) ? buf + k : buf; // 정수 4자리, 소수 2자리까지
  }
  const choiceKeys = (press) => h('div', { class: 'ox-keys c' }, [1, 2, 3, 4, 5].map((i) => h('button', {
    type: 'button', class: 'ox-key', 'aria-label': `${i}번`, onclick: (e) => press(String(i), e),
  }, X.CIRCLED[i])));
  const numberKeys = (buf, press) => [
    h('div', { class: 'ox-pad-buf' }, buf || h('span', { class: 'ph' }, '답을 눌러요')),
    h('div', { class: 'ox-keys n' },
      ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'].map((d) => h('button', { type: 'button', class: 'ox-key', onclick: (e) => press(d, e) }, d)),
      h('button', { type: 'button', class: 'ox-key', 'aria-label': '소수점', onclick: (e) => press('.', e) }, '.'),
      h('button', { type: 'button', class: 'ox-key del', 'aria-label': '지우기', onclick: (e) => press('del', e) }, '⌫'),
      h('button', { type: 'button', class: 'ox-key ok', disabled: !X.ANS_RE.test(buf), onclick: (e) => press('ok', e) }, '확인')),
  ];

  // 컴퓨터 키보드로도 넣을 수 있게
  window.addEventListener('keydown', (e) => {
    if (timerView.visible) { // 타이머가 화면을 덮고 있으면 타이머가 받는다
      if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('select')) return;
      const k = e.key === 'Enter' ? 'ok' : e.key === 'Backspace' ? 'del' : e.key;
      if (e.repeat && k !== 'del') { if (/^([0-9.]|ok)$/.test(k)) e.preventDefault(); return; } // 누르고 있으면 다음 문제까지 넘어가지 않게
      if (timer.ask) { if (/^([0-9.]|ok|del)$/.test(k) && !(k === 'ok' && e.target.closest?.('button'))) { e.preventDefault(); askPress(k); } }
      else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') timerSwipe(e.key === 'ArrowRight' ? 1 : -1);
      return;
    }
    if (ui.screen !== 'unit' || !ui.sel || e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input, textarea, select')) return;
    if (document.getElementById('view-ox')?.hidden || document.querySelector('dialog[open]')) return; // 다른 탭·로그인 창이 떠 있으면 그쪽 입력이다
    const b = curBook();
    if (!ansMode(b, ui.unit)) return;
    const k = e.key === 'Enter' ? 'ok' : e.key === 'Backspace' ? 'del' : e.key;
    if (/^([0-9.]|ok|del)$/.test(k)) { e.preventDefault(); if (!e.repeat || k === 'del') keyPress(b, ui.unit, k); } // 누르고 있으면 다음 문제까지 채점되지 않게
  });

  function answerPad(b, u) {
    const sel = ui.sel;
    const key = sel ? X.answerOf(answers, b, u, sel.step, sel.num) : null;
    const box = h('div', { class: 'ox-pad' });
    const last = ui.last;
    const lastEl = last ? h('span', { class: `ox-pad-last r-${last.res}` },
      `${last.num}번 `, markEl(last.res, 'sm'),
      last.res === 'X' ? ` 내 답 ${X.showAnswer(last.key.kind, last.given)}` : '') : null; // 틀려도 정답은 안 보여줌 (다시 풀어 보게)
    if (!sel) {
      box.append(h('div', { class: 'ox-pad-head' }, h('span', null, '번호를 누르면 내 답을 넣을 수 있어요'), lastEl));
      return box;
    }
    const head = h('div', { class: 'ox-pad-head' },
      h('b', null, `${stepName(b, sel.step)} · ${sel.num}번`),
      key ? h('span', { class: 'ox-pad-kind' }, key.kind === 'c' ? '객관식' : '단답형') : null,
      lastEl,
      h('button', { type: 'button', class: 'ox-pad-skip', onclick: () => { ui.sel = nextCell(b, u, sel.step, sel.num); ui.buf = ''; ctx.rerender(); } }, '건너뛰기 ›'));
    box.append(head);
    if (!key) {
      box.append(h('p', { class: 'ox-pad-none' }, '이 문제는 정답이 없어요. 위에서 "표시 찍기"로 기록해요.'));
      return box;
    }
    const press = (k, e) => padPress(e, selCell, () => keyPress(b, u, k));
    box.append(...[key.kind === 'c' ? choiceKeys(press) : numberKeys(ui.buf, press)].flat());
    return box;
  }

  function fillO(b, u, s, upTo) {
    const info = X.stepInfo(idx, b, u, s);
    const list = [];
    const date = recDate();
    for (const n of X.stepNums(info)) {
      if (n > upTo) break;
      if (!X.problem(idx, b, u, s, n)) list.push({ t: 'mark', book: b, unit: u, step: s, num: n, round: 0, res: 'O', date });
    }
    if (!list.length) { ctx.toast('채울 빈칸이 없어요.'); return; }
    change(list);
    ctx.toast(`${list.length}문제를 ○로 채웠어요.`, 4000, {
      label: '되돌리기',
      fn: () => change(list.map((c) => ({ ...c, res: null }))),
    });
  }

  function numInput({ value, min, max, label, onSet }) {
    return h('input', {
      class: 'ox-num', type: 'number', inputmode: 'numeric', pattern: '[0-9]*', min, max,
      value: value || '', placeholder: '0', 'aria-label': label,
      onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
      onchange: (e) => {
        const v = e.target.value.trim() === '' ? min : Number(e.target.value);
        if (!Number.isInteger(v) || v < min || v > max) {
          ctx.toast(`${min}~${max} 사이 숫자로 적어 주세요.`);
          e.target.value = value || '';
          return;
        }
        onSet(v);
      },
    });
  }

  function stepCard(b, u, s) {
    const info = X.stepInfo(idx, b, u, s);
    const st = X.unitStats(idx, b, u).steps[s];
    const ro = readOnly();
    const name = stepName(b, s);
    const setStep = (patch) => change([{ t: 'step', book: b, unit: u, step: s, count: info.count, start: info.start, ...patch }]);
    const fkey = `${b}/${u}/${s}`;
    const last = info.start + info.count - 1;
    const fillTo = Math.min(Math.max(ui.fillTo[fkey] ?? last, info.start), last);

    const card = h('section', { class: 'ox-card ox-step', 'data-step': s },
      h('div', { class: 'ox-card-head' },
        h('span', { class: 'ox-card-title' }, name),
        ro
          ? h('span', { class: 'ox-muted' }, info.count ? `${info.count}문제` : '문제 수 미입력')
          : h('label', { class: 'ox-count' }, '문제 수',
            numInput({ value: info.count, min: 0, max: X.MAX_COUNT, label: `${name} 문제 수`, onSet: (v) => setStep({ count: v }) }))),
    );
    if (!info.count) {
      card.append(h('p', { class: 'ox-hint' }, ro ? '아직 문제 수를 적지 않았어요.' : `책에서 ${name} 문제가 몇 개인지 보고 적어 주세요. 번호 칸이 깔려요.`));
      return card;
    }
    card.append(h('div', { class: 'ox-mini' },
      `${st.solved}/${st.total}`, st.X ? ` · ✕ ${st.X}` : '', st.T ? ` · △ ${st.T}` : '', st.S ? ` · ★ ${st.S}` : '', st.O ? ` · ○ ${st.O}` : ''));

    const answering = ansMode(b, u) && isKeyed(b, u, s);
    const noting = noteMode();
    const nsel = noting ? noteSel() : ansMode(b, u) ? null : markSel();
    const grid = h('div', { class: 'ox-grid' });
    for (const n of X.stepNums(info)) {
      const p = X.problem(idx, b, u, s, n);
      const res = p ? p.tries[0].res : '';
      const again = p && p.tries.length > 1;
      const mine = p && p.tries[0].ans != null ? p.tries[0].ans : null;
      const key = mine != null && answers ? X.answerOf(answers, b, u, s, n) : null;
      const inner = [
        h('span', { class: 'ox-n' }, n),
        res ? markEl(res) : h('span', { class: 'mk mk-none' }, ''),
        again ? h('span', { class: `ox-again mk-${p.tries[p.tries.length - 1].res}`, title: '다시 본 문제' }) : null,
        mine != null && !ro ? h('span', { class: 'ox-mine' }, X.showAnswer(key?.kind || 'n', mine)) : null,
      ];
      const notes = X.notesOf(idx, b, u, s, n).length;
      if (notes) inner.push(noteIcon('ox-has-note'));
      const label = `${n}번 ${res ? X.MARK_NAME[res] : '기록 없음'}${notes ? ` · 코멘트 ${notes}개` : ''}`;
      const selCls = (answering && ui.sel && ui.sel.step === s && ui.sel.num === n) || (nsel && nsel.step === s && nsel.num === n) ? ' sel' : '';
      grid.append(ro
        ? h('div', { class: `ox-cell r-${res || 'none'}`, 'aria-label': label }, inner)
        : h('button', {
          class: `ox-cell r-${res || 'none'}${selCls}`, type: 'button', 'aria-label': label, 'data-num': n,
          onclick: () => {
            if (noting) selectNote(s, n);
            else if (answering) selectCell(s, n);
            else { if (ansMode(b, u)) ui.mode = 'mark'; selectMark(s, n); } // 정답 없는 구분은 표시 찍기로
          },
        }, inner));
    }
    card.append(grid);
    if (ro) card.append(stepNotes(b, u, s));

    if (!ro && !answering && !noting) {
      card.append(h('div', { class: 'ox-fill' },
        numInput({ value: fillTo, min: info.start, max: last, label: '여기까지', onSet: (v) => { ui.fillTo[fkey] = v; ctx.rerender(); } }),
        h('span', null, '번까지'),
        h('button', { class: 'ox-btn soft', type: 'button', onclick: () => fillO(b, u, s, fillTo) }, '빈칸 ○로 채우기')));
      card.append(h('label', { class: 'ox-start' }, '책 번호가 다르면 시작 번호',
        numInput({ value: info.start, min: 1, max: 9999, label: '시작 번호', onSet: (v) => setStep({ start: v }) }),
        '번'));
    }
    return card;
  }

  function unitScreen() {
    const b = curBook();
    const u = ui.unit;
    if (!X.unitOf(b, u)) { ui.screen = 'home'; return homeScreen(); }
    const ro = readOnly();
    const out = [
      topBar(X.bookLabel(b), () => go('home', { unit: null })),
      fromBanner(),
      h('h1', { class: 'ox-h1' }, unitName(b, u)),
    ];
    if (!ro) {
      out.push(h('label', { class: 'ox-date' },
        h('span', null, '푼 날'),
        h('input', {
          type: 'date', value: recDate(), max: ctx.today(),
          onchange: (e) => { if (e.target.value && e.target.value <= ctx.today()) { ui.date = e.target.value === ctx.today() ? null : e.target.value; ctx.rerender(); } },
        }),
        h('b', null, L.formatDate(recDate()))));
    }
    if (!ro && autoGrade(b, u) && !ctx.isStudent()) {
      out.push(h('section', { class: 'ox-card ox-keyhint' },
        h('b', null, '이 단원은 정답이 들어 있어요'),
        h('p', null, '학생 계정으로 로그인하면 내 답을 넣어서 자동으로 채점할 수 있어요.'),
        h('button', { class: 'ox-btn', type: 'button', onclick: () => ctx.openStudentLogin() }, '학생 계정 로그인')));
    }
    if (!ro && timer.on && timer.mode && timerAt().startsWith(`${b}/${u}/`)) ui.mode = timer.mode; // 새로고침해도 시작할 때 방식 그대로
    const answering = ansMode(b, u);
    if (answering && ui.sel && !isKeyed(b, u, ui.sel.step)) ui.sel = null;
    if (!ro && timer.on && timer.key?.startsWith(`${b}/${u}/`) && !timerSel(b, u)) { // 새로고침했으면 재던 문제로
      const [step, num] = timer.key.split('/').slice(-2).map(Number);
      const info = X.stepInfo(idx, b, u, step);
      if (num >= info.start && num < info.start + info.count && (!answering || isKeyed(b, u, step))) setTimerSel(b, u, { step, num });
    }
    if (answering && !ui.sel && !ui.last) ui.sel = firstOpen(b, u); // 처음 들어오면 아직 안 넣은 첫 문제부터
    if (!ro && !answering && !noteMode()) {
      // 표시 찍기도 아직 안 찍은 첫 번호부터 (문제 수를 줄여서 없어진 번호면 다시)
      const ms = markSel();
      if (!ms || ms.num >= X.stepInfo(idx, b, u, ms.step).start + X.stepInfo(idx, b, u, ms.step).count) {
        const f = firstOpen(b, u, { all: true });
        ui.markSel = f ? { unit: u, ...f } : null;
      }
    }
    for (const s of X.stepNos(b)) out.push(stepCard(b, u, s));
    if (ro) {
      out.push(h('p', { class: 'ox-note' }, 'O/X는 학생이 직접 기록해요. 부모님 모드에서는 볼 수만 있어요.'));
      return out;
    }
    const noting = noteMode();
    out.push(h('p', { class: 'ox-note' }, noting
      ? '번호를 누르고 아래에 코멘트를 남겨요. 여러 개 쌓을 수 있고, 다시 볼 문제에서도 같이 보여요.'
      : answering
        ? '번호를 누르고 아래에서 내 답을 누르면 바로 채점돼요. 반만 맞았거나 풀다 만 문제는 "표시 찍기"에서 △로 바꿔요.'
        : '번호를 누르고 아래에서 표시를 누르면 바로 저장되고 다음 번호로 넘어가요.'));
    const dock = h('div', { class: 'ox-dock' }, timerBar(b, u));
    const modes = [...(canAnswer(b, u) ? [{ id: 'ans', label: '내 답 넣기' }] : []), { id: 'mark', label: '표시 찍기' }, { id: 'note', label: '코멘트' }];
    dock.append(seg(modes, modes.some((m) => m.id === ui.mode) ? ui.mode : 'mark', (id) => {
      // 방금 채점한 문제에 바로 코멘트를 달 수 있게
      if (id === 'note' && ui.mode === 'ans' && ui.last) ui.noteSel = { unit: u, step: ui.last.step, num: ui.last.num };
      ui.mode = id;
      ctx.rerender();
    }, 'dock'));
    if (answering) {
      dock.append(answerPad(b, u));
    } else if (noting) {
      dock.append(notePanel(b, u));
    } else {
      dock.append(markPad(b, u));
    }
    out.push(dock);
    return out;
  }

  /** 표시 찍기 판: 고른 번호 + 표시 버튼 */
  function markPad(b, u) {
    const sel = markSel();
    const p = sel ? X.problem(idx, b, u, sel.step, sel.num) : null;
    const cur = p ? p.tries[0].res : '';
    const head = sel
      ? h('div', { class: 'ox-pad-head' },
        h('b', null, `${stepName(b, sel.step)} · ${sel.num}번`),
        cur ? h('span', { class: 'ox-pad-last' }, '지금 ', markEl(cur, 'sm')) : null,
        h('button', { type: 'button', class: 'ox-pad-skip', onclick: () => {
          const next = nextCell(b, u, sel.step, sel.num, { all: true });
          if (next) selectMark(next.step, next.num);
        } }, '건너뛰기 ›'))
      : h('div', { class: 'ox-pad-head' }, h('span', null, '번호를 누르면 표시를 찍을 수 있어요'));
    return h('div', { class: 'ox-markpad' }, head,
      h('div', { class: 'ox-brushbar', role: 'group', 'aria-label': '찍을 표시' },
        BRUSHES.map((br) => h('button', {
          type: 'button', class: `ox-brush${sel && cur === br.res && br.res ? ' on' : ''} b-${br.res || 'E'}`,
          disabled: !sel || (!br.res && !cur),
          onclick: () => applyMark(b, u, br.res),
        }, h('span', { class: 'ox-brush-mk' }, br.res ? X.MARK[br.res] : '⌫'), h('span', null, br.label)))));
  }

  // ---------- 문제별 코멘트 (학생만 남김) ----------

  const noteIcon = (cls) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    el.setAttribute('class', cls);
    el.setAttribute('viewBox', '0 0 16 16');
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = '<path d="M3 2.5h10a1.5 1.5 0 0 1 1.5 1.5v6A1.5 1.5 0 0 1 13 11.5H7.5L4 14v-2.5H3A1.5 1.5 0 0 1 1.5 10V4A1.5 1.5 0 0 1 3 2.5z" fill="currentColor"/>';
    return el;
  };
  const newNoteId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (x) => (x % 36).toString(36)).join('');
  const nkey = (b, u, s, n) => `${b}/${u}/${s}/${n}`;

  function selectNote(s, n) {
    ui.noteSel = { unit: ui.unit, step: s, num: n };
    ctx.rerender();
  }

  function addNote(b, u, s, n, input) {
    const text = X.cleanNote(input.value);
    if (!text) { ctx.toast('코멘트 내용을 적어 주세요.'); return; }
    if (text.length > X.NOTE_MAX) { ctx.toast(`코멘트는 ${X.NOTE_MAX}자까지 적을 수 있어요.`); return; }
    input.blur();
    input.value = '';
    ui.noteDraft[nkey(b, u, s, n)] = '';
    if (ui.noteOpen === nkey(b, u, s, n)) ui.noteOpen = null;
    change([{ t: 'note', id: newNoteId(), book: b, unit: u, step: s, num: n, text, date: ctx.today() }]);
  }

  function deleteNote(b, u, s, n, nt) {
    change([{ t: 'note', id: nt.id, text: null }]);
    ctx.toast('코멘트를 지웠어요.', 4000, {
      label: '되돌리기', fn: () => change([{ t: 'note', id: nt.id, book: b, unit: u, step: s, num: n, text: nt.text, date: nt.date }]),
    });
  }

  /** 코멘트 목록. 학생이면 지우기 버튼 */
  function noteList(b, u, s, n, list) {
    const del = !readOnly() && ctx.isStudent();
    return h('ul', { class: 'ox-notes' }, list.map((nt) => h('li', { class: 'ox-nt' },
      h('span', { class: 'ox-nt-d' }, L.formatShort(nt.date).replace(/ \(.\)$/, '')),
      h('span', { class: 'ox-nt-t' }, nt.text),
      del ? h('button', { type: 'button', class: 'ox-nt-del', 'aria-label': '코멘트 지우기', onclick: () => deleteNote(b, u, s, n, nt) }, '지우기') : null)));
  }

  /** 코멘트 쓰는 칸 (학생 계정 로그인했을 때만) */
  function noteForm(b, u, s, n) {
    if (!ctx.isStudent()) {
      return h('div', { class: 'ox-note-login' },
        h('span', null, '코멘트는 학생 계정으로 로그인하면 남길 수 있어요.'),
        h('button', { class: 'ox-btn small', type: 'button', onclick: () => ctx.openStudentLogin() }, '로그인'));
    }
    const k = nkey(b, u, s, n);
    const input = h('textarea', {
      class: 'ox-note-in', rows: 2, maxlength: X.NOTE_MAX, 'aria-label': `${n}번 코멘트`,
      placeholder: '예: 부호 실수. 다음엔 그래프부터 그려 보기',
      value: ui.noteDraft[k] || '',
      oninput: (e) => { ui.noteDraft[k] = e.target.value; },
    });
    return h('div', { class: 'ox-note-form' }, input,
      h('button', { class: 'ox-btn', type: 'button', onclick: () => addNote(b, u, s, n, input) }, '남기기'));
  }

  /** 단원 화면 아래 코멘트 판 */
  function notePanel(b, u) {
    const sel = noteSel();
    const box = h('div', { class: 'ox-notepanel' });
    if (!sel) {
      box.append(h('div', { class: 'ox-pad-head' }, h('span', null, '번호를 누르면 그 문제 코멘트를 보고 남길 수 있어요')));
      return box;
    }
    const list = X.notesOf(idx, b, u, sel.step, sel.num);
    box.append(h('div', { class: 'ox-pad-head' },
      h('b', null, `${stepName(b, sel.step)} · ${sel.num}번 코멘트`),
      list.length ? h('span', { class: 'ox-pad-kind' }, `${list.length}개`) : null));
    if (list.length) box.append(noteList(b, u, sel.step, sel.num, list));
    box.append(noteForm(b, u, sel.step, sel.num));
    return box;
  }

  /** 부모님 화면: 구분 카드 아래에 코멘트 모아 보기 */
  function stepNotes(b, u, s) {
    const rows = [];
    for (const n of X.stepNums(X.stepInfo(idx, b, u, s))) {
      const list = X.notesOf(idx, b, u, s, n);
      if (list.length) rows.push(h('div', { class: 'ox-stepnote' }, h('b', null, `${n}번`), noteList(b, u, s, n, list)));
    }
    return rows.length ? h('div', { class: 'ox-stepnotes' }, h('span', { class: 'ox-stepnotes-h' }, noteIcon('ox-nt-ic'), '코멘트'), rows) : null;
  }

  /** 다시 볼 문제 한 줄 아래: 코멘트, 정답 보기·코멘트 남기기 버튼 */
  function reviewNotes(p) {
    const list = X.notesOf(idx, p.book, p.unit, p.step, p.num);
    const k = nkey(p.book, p.unit, p.step, p.num);
    const canWrite = !readOnly() && ctx.isStudent();
    const out = [];
    if (list.length) out.push(noteList(p.book, p.unit, p.step, p.num, list));
    const writing = canWrite && ui.noteOpen === k;
    const acts = [
      readOnly() ? null : revealEl(p),
      canWrite && !writing ? h('button', { type: 'button', class: 'ox-reveal ox-note-add', onclick: () => { ui.noteOpen = k; ctx.rerender(); } },
        noteIcon('ox-nt-ic'), list.length ? '코멘트 더 남기기' : '코멘트 남기기') : null,
    ].filter(Boolean);
    if (acts.length) out.push(h('div', { class: 'ox-rv-acts' }, acts));
    if (writing) out.push(noteForm(p.book, p.unit, p.step, p.num));
    return out.length ? h('div', { class: 'ox-rv-notes' }, out) : null;
  }

  // ---------- 다시 볼 문제 ----------

  function recordAgain(p, res, e) {
    if (bounced(e)) return; // 줄이 바로 옮겨 가서, 두 번 누르면 두 번째가 그 자리에 온 다음 문제에 찍힌다
    putAt(e);
    const c = { t: 'mark', book: p.book, unit: p.unit, step: p.step, num: p.num, round: X.nextRound(p), res, date: ctx.today() };
    change([c]);
    const where = `${unitName(p.book, p.unit)} ${stepName(p.book, p.step)} ${p.num}번`;
    ctx.toast(res === 'O' ? `${where}: ○ 이제 목록에서 빠져요.` : `${where}: ${X.MARK[res]} 남겼어요.`, 4000, {
      label: '되돌리기', fn: () => { lastPut.at = -1e9; change([{ ...c, res: null }]); },
    });
  }

  function historyEl(p) {
    const key = answers ? X.answerOf(answers, p.book, p.unit, p.step, p.num) : null;
    return h('span', { class: 'ox-hist' }, p.tries.map((t, i) => [
      i ? h('span', { class: 'ox-arrow' }, '→') : null,
      h('span', { class: 'ox-try' }, markEl(t.res, 'sm'), ` ${L.formatShort(t.date).replace(/ \(.\)$/, '')}`,
        t.ans != null ? ` (내 답 ${X.showAnswer(key?.kind || 'n', t.ans)})` : ''),
    ]));
  }

  /** 다시 볼 문제의 정답 (먼저 다시 풀어 보라고 눌러야 보인다) */
  function revealEl(p) {
    const key = answers ? X.answerOf(answers, p.book, p.unit, p.step, p.num) : null;
    if (!key) return null;
    const k = `${p.book}/${p.unit}/${p.step}/${p.num}`;
    if (ui.reveal.has(k)) return h('span', { class: 'ox-reveal on' }, `정답 ${X.showAnswer(key.kind, key.answer)}`);
    return h('button', { type: 'button', class: 'ox-reveal', onclick: () => { ui.reveal.add(k); ctx.rerender(); } }, '정답 보기');
  }

  const filterChips = () => chips([{ id: '', label: '전체' }, ...seriesItems()], ui.filter,
    (id) => { ui.filter = id; if (id) ui.series = id; ctx.rerender(); });
  const curFilter = () => (ui.filter ? { series: ui.filter } : null);

  function reviewScreen() {
    const items = X.reviewItems(idx, curFilter());
    const ro = readOnly();
    const rs = X.reviewedStats(idx, curFilter());
    const out = [
      topBar('오답 노트', () => go('home')),
      h('h1', { class: 'ox-h1' }, '다시 볼 문제'),
      filterChips(),
      h('p', { class: 'ox-lead' }, items.length
        ? `${items.length}문제 · 오래전에 틀린 문제가 위에 있어요.`
        : '다시 볼 문제가 없어요.'),
    ];
    if (rs.reviewed) out.push(h('p', { class: 'ox-lead sub' }, `지금까지 다시 본 ${rs.reviewed}문제 중 ${rs.fixed}문제를 맞혔어요.`));

    let group = null;
    let card = null;
    for (const p of items) {
      const g = `${p.book}/${p.unit}`;
      if (g !== group) {
        group = g;
        out.push(h('div', { class: 'ox-section' }, `${X.bookLabel(p.book)} · ${unitName(p.book, p.unit)}`));
        card = h('section', { class: 'ox-card flush' });
        out.push(card);
      }
      const days = L.dayDiff(p.last.date, ctx.today());
      card.append(h('div', { class: 'ox-rv' },
        h('div', { class: 'ox-rv-main' },
          h('span', { class: 'ox-rv-title' }, `${stepName(p.book, p.step)} · ${p.num}번`, h('span', { class: 'ox-rv-ago' }, days <= 0 ? '오늘' : `${days}일 전`)),
          historyEl(p)),
        ro ? null : h('div', { class: 'ox-rv-btns', role: 'group', 'aria-label': `${p.num}번 다시 본 결과` },
          ['O', 'T', 'X'].map((res) => h('button', {
            type: 'button', class: `ox-pick p-${res}`, 'aria-label': X.MARK_NAME[res], onclick: (e) => recordAgain(p, res, e),
          }, X.MARK[res]))),
        reviewNotes(p)));
    }
    if (!ro && items.length) out.push(h('p', { class: 'ox-note' }, '다시 풀어 보고 결과를 눌러요. ○를 누르면 목록에서 빠지고, △·✕는 그대로 남아요.'));
    return out;
  }

  // ---------- 날짜별 기록 ----------

  function daysScreen() {
    const list = X.dateList(idx, curFilter());
    const out = [
      topBar('오답 노트', () => go('home')),
      h('h1', { class: 'ox-h1' }, '날짜별 기록'),
      filterChips(),
    ];
    if (!list.length) {
      out.push(h('p', { class: 'ox-lead' }, '아직 기록한 문제가 없어요.'));
      return out;
    }
    const sum = list.reduce((a, d) => ({ solved: a.solved + d.solved, X: a.X + d.X, T: a.T + d.T, S: a.S + d.S, O: a.O + d.O }), { solved: 0, X: 0, T: 0, S: 0, O: 0 });
    out.push(h('p', { class: 'ox-lead' }, `${list.length}일 동안 ${sum.solved}문제 · ✕ ${sum.X} · △ ${sum.T} · ★ ${sum.S}`));
    out.push(h('section', { class: 'ox-card flush' }, list.map((d) => h('div', { class: 'ox-day' },
      h('span', { class: 'ox-day-d' }, L.formatShort(d.date)),
      h('span', { class: 'ox-day-n' }, `${d.solved}문제`),
      h('span', { class: 'ox-day-r' }, d.X ? h('span', { class: 'c-X' }, `✕ ${d.X}`) : null, d.T ? h('span', { class: 'c-T' }, `△ ${d.T}`) : null,
        d.S ? h('span', { class: 'c-S' }, `★ ${d.S}`) : null,
        !d.X && !d.T && !d.S ? h('span', { class: 'c-O' }, '다 맞음') : null),
      ))));
    return out;
  }

  // ---------- 책 추가·고치기 (학생이 추가한 책만) ----------

  const newUnitId = () => `u${Math.random().toString(36).slice(2, 8)}`;

  function openEditor(seriesId, subject = null) {
    if (readOnly()) return;
    const s = seriesId ? X.seriesById(seriesId) : null;
    if (s && !s.custom) return;
    const units = {};
    for (const sub of X.SUBJECTS) units[sub.id] = (s?.units?.[sub.id] || []).map((u) => ({ ...u }));
    ui.draft = {
      id: s ? s.id : null,
      name: s ? s.name : '',
      subjects: s ? [...s.subjects] : [],
      sections: s ? [...s.sections] : [...X.DEFAULT_SECTIONS],
      times: s?.times ? X.cleanTimes(s.sections, s.times) : [], // 구분 순서대로. 안 정한 칸은 비워 둔다
      units,
      tab: subject || (s ? s.subjects[0] : null),
      bulk: '',
      busy: false,
    };
    ui.draft.initial = JSON.stringify(draftValue());
    go('edit');
  }

  const draftValue = () => {
    const d = ui.draft;
    return { id: d.id, name: d.name, subjects: d.subjects, sections: d.sections, times: X.cleanTimes(d.sections, d.times), units: d.units };
  };
  const draftDirty = () => ui.draft && JSON.stringify(draftValue()) !== ui.draft.initial;

  function leaveEditor() {
    if (draftDirty() && !window.confirm('저장하지 않은 내용이 있어요. 그래도 나갈까요?')) return;
    ui.draft = null;
    go('home');
  }

  /** 지우려는 단원·구분에 기록이 있으면 묻기 */
  function solvedIn(book, unitId, step = null) {
    let n = 0;
    for (const p of idx.probs.values()) {
      if (p.book === book && (unitId == null || p.unit === unitId) && (step == null || p.step === step) && p.tries[0]?.round === 0) n++;
    }
    return n;
  }

  async function saveDraft() {
    const d = ui.draft;
    // 아래 '여러 단원 한 번에'에 적어 두고 추가를 안 눌렀으면 같이 넣는다
    if (d.bulk.trim() && d.tab) addBulk();
    const r = X.cleanSeries(draftValue(), { others: X.allSeries(), newId: newUnitId });
    if (r.error) { ctx.toast(r.error, 3500); return; }
    d.busy = true;
    ctx.rerender();
    try {
      const { id } = await ctx.api('ox/books', { op: 'save', book: { id: d.id, ...r.value } });
      const isNew = !d.id;
      if (!isNew && JSON.stringify(r.value.times) !== JSON.stringify(JSON.parse(d.initial).times)) { // 책에서 시간을 새로 정했으면 이 기기에서 바꿔 둔 시간은 버린다
        setTimer({ times: Object.fromEntries(Object.entries(timer.times).filter(([k]) => !k.startsWith(`${id}-`))) });
      }
      ui.draft = null;
      ui.series = id;
      ui.subjects[id] = d.tab && r.value.subjects.includes(d.tab) ? d.tab : r.value.subjects[0]; // 고치던 과목을 보여 준다
      await ctx.refresh();
      go('home');
      ctx.toast(isNew ? `'${r.value.name}' 책을 추가했어요.` : '저장했어요.');
    } catch (e) {
      console.error(e);
      d.busy = false;
      ctx.rerender();
      ctx.toast(e.message || '저장하지 못했어요. 인터넷 연결을 확인해 주세요.', 3500);
    }
  }

  async function deleteBook() {
    const d = ui.draft;
    if (!ui.confirmDelete) {
      ui.confirmDelete = true;
      ctx.rerender();
      setTimeout(() => { if (ui.confirmDelete) { ui.confirmDelete = false; ctx.rerender(); } }, 5000);
      return;
    }
    ui.confirmDelete = false;
    try {
      await ctx.api('ox/books', { op: 'delete', id: d.id });
      ui.draft = null;
      ui.series = X.allSeries()[0].id;
      await ctx.refresh();
      go('home');
      ctx.toast('책과 그 기록을 지웠어요.');
    } catch (e) {
      console.error(e);
      ctx.toast(e.message || '지우지 못했어요.');
    }
  }

  function addBulk() {
    const d = ui.draft;
    const names = d.bulk.split('\n').map((x) => x.trim()).filter(Boolean);
    for (const name of names) d.units[d.tab].push({ id: newUnitId(), name });
    d.bulk = '';
    return names.length;
  }

  function textInput({ value, placeholder, maxLength, label, onInput, cls = 'ox-input' }) {
    return h('input', {
      class: cls, type: 'text', value, placeholder, maxLength, 'aria-label': label,
      oninput: (e) => onInput(e.target.value),
      onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
    });
  }

  function editScreen() {
    const d = ui.draft;
    if (!d || readOnly()) { ui.screen = 'home'; return homeScreen(); }
    if (d.tab && !d.subjects.includes(d.tab)) d.tab = d.subjects[0] || null;
    if (!d.tab && d.subjects.length) d.tab = d.subjects[0];
    const out = [
      topBar('오답 노트', leaveEditor, { badge: false }),
      h('h1', { class: 'ox-h1' }, d.id ? '책 고치기' : '책 추가'),
    ];

    out.push(h('section', { class: 'ox-card' },
      h('div', { class: 'ox-label' }, '책 이름'),
      textInput({ value: d.name, placeholder: '예) 쎈, 마플 시너지', maxLength: X.NAME_MAX, label: '책 이름', onInput: (v) => { d.name = v; } }),
      h('p', { class: 'ox-hint' }, '진도표 할 일에 이 이름이 들어가 있으면 할 일 화면에서 바로 기록할 수 있어요.')));

    out.push(h('section', { class: 'ox-card' },
      h('div', { class: 'ox-label' }, '과목'),
      h('p', { class: 'ox-hint ox-hint-top' }, '이 책에 있는 과목을 모두 골라요. 과목마다 한 권처럼 따로 기록해요.'),
      h('div', { class: 'ox-toggles' }, X.SUBJECTS.map((s) => {
        const on = d.subjects.includes(s.id);
        return h('button', {
          type: 'button', class: `ox-toggle${on ? ' on' : ''}`, 'aria-pressed': on ? 'true' : 'false',
          onclick: () => {
            if (on && d.id && solvedIn(X.bookId(d.id, s.id)) && !window.confirm(`${s.name} 기록이 있어요. 과목을 빼면 기록이 안 보이게 돼요(다시 고르면 돌아와요). 뺄까요?`)) return;
            d.subjects = on ? d.subjects.filter((x) => x !== s.id) : X.SUBJECTS.map((x) => x.id).filter((x) => x === s.id || d.subjects.includes(x));
            if (!on) d.tab = s.id;
            ctx.rerender();
          },
        }, on ? '✓ ' : '', s.name);
      }))));

    const secCard = h('section', { class: 'ox-card' },
      h('div', { class: 'ox-label' }, '구분'),
      h('p', { class: 'ox-hint ox-hint-top' }, '단원 안에서 문제가 나뉘는 이름이에요. 수분감은 STEP 1·2, 쎈은 A·B·C처럼요.'),
      h('div', { class: 'ox-presets' }, SECTION_PRESETS.map((p) => h('button', {
        type: 'button', class: 'ox-preset',
        onclick: () => {
          const removed = d.id ? d.sections.slice(p.value.length).map((_, i) => p.value.length + i + 1) : [];
          if (removed.some((s) => d.subjects.some((sub) => solvedIn(X.bookId(d.id, sub), null, s)))
            && !window.confirm('빠지는 구분에 기록이 있어요. 기록이 안 보이게 돼요(다시 늘리면 돌아와요). 바꿀까요?')) return;
          d.sections = [...p.value];
          ctx.rerender();
        },
      }, p.label))));
    d.sections.forEach((name, i) => {
      const lastOne = i === d.sections.length - 1 && d.sections.length > 1;
      const [limit, extra, every] = X.cleanTimes(d.sections, d.times)[i];
      secCard.append(h('div', { class: 'ox-editrow' },
        h('span', { class: 'ox-editno' }, i + 1),
        textInput({ value: name, placeholder: `구분 ${i + 1}`, maxLength: X.SECTION_MAX, label: `구분 ${i + 1} 이름`, onInput: (v) => { d.sections[i] = v; } }),
        lastOne ? h('button', {
          type: 'button', class: 'ox-del', 'aria-label': '이 구분 빼기',
          onclick: () => {
            if (d.id && d.subjects.some((sub) => solvedIn(X.bookId(d.id, sub), null, i + 1))
              && !window.confirm(`'${name}' 구분에 기록이 있어요. 빼면 기록이 안 보이게 돼요(다시 늘리면 돌아와요). 뺄까요?`)) return;
            d.sections.pop();
            d.times.length = Math.min(d.times.length, d.sections.length);
            ctx.rerender();
          },
        }, '×') : h('span', { class: 'ox-del-space' }),
        h('div', { class: 'ox-timer ox-edittime' }, timePicks({ limit, extra, every }, (patch) => {
          const [l, x, n] = X.cleanTimes(d.sections, d.times)[i]; // 그릴 때 값 말고 지금 값에 얹는다 (글자를 치는 중이면 다시 안 그려서 옛날 값일 수 있다)
          d.times[i] = [patch.limit ?? l, patch.extra ?? x, patch.every ?? n];
        }, `구분 ${i + 1} `))));
    });
    if (d.sections.length < X.MAX_SECTIONS) {
      secCard.append(h('button', { type: 'button', class: 'ox-btn soft small', onclick: () => { d.sections.push(''); ctx.rerender(); } }, '+ 구분 추가'));
    }
    secCard.append(h('p', { class: 'ox-hint' }, '기록이 섞이지 않도록 맨 끝 구분만 뺄 수 있어요. 이름은 언제든 고쳐도 돼요.'));
    out.push(secCard);

    const unitCard = h('section', { class: 'ox-card' }, h('div', { class: 'ox-label' }, '단원'));
    if (!d.subjects.length) {
      unitCard.append(h('p', { class: 'ox-hint ox-hint-top' }, '과목을 먼저 골라 주세요.'));
    } else {
      if (d.subjects.length > 1) {
        unitCard.append(seg(d.subjects.map((id) => ({ id, label: `${X.subjectById(id).short} ${d.units[id].filter((u) => u.name.trim()).length}` })), d.tab,
          (id) => { d.tab = id; ctx.rerender(); }));
      }
      const list = d.units[d.tab];
      if (!list.length) unitCard.append(h('p', { class: 'ox-hint ox-hint-top' }, `${X.subjectById(d.tab).name} 단원을 목차 순서대로 적어 주세요.`));
      list.forEach((u, i) => {
        unitCard.append(h('div', { class: 'ox-editrow' },
          h('span', { class: 'ox-editno' }, i + 1),
          textInput({ value: u.name, placeholder: '단원 이름', maxLength: X.UNIT_NAME_MAX, label: `단원 ${i + 1} 이름`, onInput: (v) => { u.name = v; } }),
          h('button', {
            type: 'button', class: 'ox-del', 'aria-label': '이 단원 빼기',
            onclick: () => {
              const n = d.id ? solvedIn(X.bookId(d.id, d.tab), u.id) : 0;
              if (n && !window.confirm(`'${u.name}'에 기록한 문제가 ${n}개 있어요. 단원을 빼면 그 기록이 안 보이게 돼요. 뺄까요?`)) return;
              list.splice(i, 1);
              ctx.rerender();
            },
          }, '×')));
      });
      unitCard.append(
        h('button', { type: 'button', class: 'ox-btn soft small', onclick: () => { list.push({ id: newUnitId(), name: '' }); ctx.rerender(); } }, '+ 단원 추가'),
        h('div', { class: 'ox-label sub' }, '여러 단원 한 번에'),
        h('textarea', {
          class: 'ox-input ox-bulk', rows: 4, value: d.bulk, 'aria-label': '여러 단원 한 번에',
          placeholder: '한 줄에 하나씩\n예)\n다항식의 연산\n나머지정리',
          oninput: (e) => { d.bulk = e.target.value; },
        }),
        h('button', {
          type: 'button', class: 'ox-btn soft small',
          onclick: () => { const n = addBulk(); if (n) { ctx.rerender(); ctx.toast(`단원 ${n}개를 넣었어요.`); } },
        }, '목록에 넣기'));
    }
    out.push(unitCard);

    out.push(h('div', { class: 'ox-actions' },
      h('button', { type: 'button', class: 'ox-btn gray', onclick: leaveEditor }, '취소'),
      h('button', { type: 'button', class: 'ox-btn', disabled: d.busy, onclick: saveDraft }, d.busy ? '저장 중…' : d.id ? '저장' : '책 추가')));
    if (d.id) {
      out.push(h('section', { class: 'ox-card', style: 'margin-top:24px' },
        h('div', { class: 'ox-label' }, '책 지우기'),
        h('p', { class: 'ox-hint ox-hint-top' }, '이 책과 지금까지 기록한 O/X가 모두 지워져요. 되돌릴 수 없어요.'),
        h('button', { type: 'button', class: 'ox-btn danger', onclick: deleteBook }, ui.confirmDelete ? '한 번 더 누르면 지워져요' : '책 지우기')));
    }
    return out;
  }

  // ---------- 바깥에 내보내는 것 ----------

  /** 고른 책이 옆으로 밀려 안 보이면 보이는 데까지 민다 (다른 책을 골랐거나 화면이 바뀌었을 때만) */
  let shownChip = '';
  function showChip(area) {
    const on = area.querySelector('.ox-chip.on');
    const key = on ? `${ui.screen}:${on.textContent}` : '';
    if (key === shownChip) return;
    const row = on?.parentElement;
    if (row && !row.clientWidth) return; // 아직 안 보이는 탭
    shownChip = key;
    if (!row) return;
    const r = on.getBoundingClientRect();
    const box = row.getBoundingClientRect();
    if (r.left < box.left + 16) row.scrollLeft += r.left - box.left - 16;
    else if (r.right > box.right - 16) row.scrollLeft += r.right - box.right + 16;
  }

  let scrolledSel = '';
  function render(area) {
    const screens = { home: homeScreen, unit: unitScreen, review: reviewScreen, days: daysScreen, edit: editScreen };
    rememberBook();
    const kids = (screens[ui.screen] || homeScreen)();
    // 통째로 갈아끼우지 않고 바뀐 곳만 고친다 (누를 때마다 깜빡이지 않게)
    morph(area, h('div', null, h('div', { class: `ox ox-${ui.screen}` }, kids)));
    timerSync();
    showChip(area);
    // 고른 칸이 아래 입력판에 가려지면 위로 올린다 (칸이 바뀌었을 때만: 저장 후 다시 그릴 때 또 움직이지 않게)
    const cur = ui.screen !== 'unit' ? null : noteMode() ? noteSel() : ansMode(curBook(), ui.unit) ? ui.sel : markSel();
    const selKey = cur ? `${ui.mode}:${ui.unit}:${cur.step}:${cur.num}` : '';
    if (selKey === scrolledSel) return;
    scrolledSel = selKey;
    const cell = selKey && area.querySelector(`.ox-step[data-step="${cur.step}"] .ox-cell.sel`);
    const dock = cell && area.querySelector('.ox-dock');
    if (cell && dock) {
      const r = cell.getBoundingClientRect();
      const limit = dock.getBoundingClientRect().top - 12;
      if (r.bottom > limit) window.scrollBy({ top: r.bottom - limit, behavior: 'smooth' });
      else if (r.top < 8) window.scrollBy({ top: r.top - 60, behavior: 'smooth' });
    }
  }

  /** 할 일 화면의 책 항목에 붙는 그날 기록 줄 */
  function taskLine(task, date, { asText = false } = {}) {
    const m = X.matchBook(task.s, task.t);
    if (!m) return null;
    const c = X.dayStats(idx, date, m.book ? { book: m.book } : { series: m.series });
    const text = c.solved
      ? [`이날 푼 문제 ${c.solved}`, c.X ? ` · ✕ ${c.X}` : '', c.T ? ` · △ ${c.T}` : '']
      : ['이날 기록한 문제 없음'];
    const info = h('span', { class: 'ox-taskinfo' }, text);
    if (asText || readOnly() || date > ctx.today()) return h('span', { class: 'ox-taskline' }, info);
    // 할 일에 단원까지 적혀 있으면 ('Ch.3', '확률의 계산') 그 단원 화면으로 바로
    const unit = m.book ? X.matchUnit(m.book, task.t, task.s) : null;
    return h('span', { class: 'ox-taskline' }, info,
      h('button', {
        class: 'ox-taskbtn', type: 'button',
        onclick: () => {
          if (m.book) ui.subjects[m.series] = X.parseBook(m.book).subject;
          Object.assign(ui, { screen: unit ? 'unit' : 'home', unit, from: date, date: date === ctx.today() ? null : date, series: m.series, draft: null, sel: null, last: null, buf: '', mode: 'ans' });
          ctx.openTab();
        },
      }, unit && autoGrade(m.book, unit) ? '채점하기 ›' : 'O/X 기록 ›'));
  }

  function leaveFrom() { ui.from = null; ui.date = null; }

  return { setRaw, setAnswers, render, taskLine, leaveFrom };
}
