// 오답 O/△/X 기록 화면 (오답 탭 + 할 일 화면의 책 항목)
// 부모님 체크와는 완전히 따로 움직인다: 다른 표(ox_*)에 저장하고, 부모님 모드에서는 볼 수만 있다.

import * as L from './logic.js';
import * as X from './ox.js';

const QUEUE_KEY = 'studycheck.oxQueue';
const BRUSHES = [
  { res: 'X', label: '틀림' },
  { res: 'T', label: '헷갈림' },
  { res: 'O', label: '맞음' },
  { res: '', label: '지우기' },
];
const SECTION_PRESETS = [
  { label: 'STEP 1·2', value: ['STEP 1', 'STEP 2'] },
  { label: 'A·B·C', value: ['A', 'B', 'C'] },
  { label: '구분 없음', value: ['문제'] },
];

/**
 * ctx: { h, api, toast, isParent(), today(), rerender(), refresh(), bump(), goDay(date), openTab() }
 */
export function createOx(ctx) {
  const { h } = ctx;
  let raw = { books: [], steps: [], marks: [] };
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
    date: null,              // 기록하는 날 (null = 오늘)
    from: null,              // 할 일 화면에서 왔으면 그 날짜
    brush: 'X',
    fillTo: {},
    draft: null,             // 책 추가·고치기 중인 내용
    confirmDelete: false,
  };

  // ---------- 저장 ----------

  function loadQueue() {
    try { return JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]'); } catch { return []; }
  }
  function saveQueue() {
    try { localStorage.setItem(QUEUE_KEY, JSON.stringify(queue)); } catch { /* 저장 불가: 메모리에만 */ }
  }
  function rebuild() { idx = X.buildIndex(X.applyChanges(raw, queue)); }

  function setRaw(ox) {
    raw = { books: [], steps: [], marks: [], ...(ox || {}) };
    X.setCustomSeries(raw.books);
    if (!X.seriesById(ui.series)) ui.series = X.allSeries()[0].id; // 지워진 책
    if (ui.filter && !X.seriesById(ui.filter)) ui.filter = '';
    rebuild();
  }

  function change(list) {
    if (!list.length) return;
    const at = Date.now();
    for (const c of list) queue.push({ ...c, at });
    saveQueue();
    rebuild();
    saveError = '';
    ctx.rerender();
    clearTimeout(flushTimer);
    flushTimer = setTimeout(flush, 600);
  }

  async function flush() {
    clearTimeout(flushTimer);
    if (saving || !queue.length) return;
    saving = true;
    ctx.bump();
    const batch = queue.slice(0, 600);
    let retry = false;
    try {
      await ctx.api('ox', { changes: batch.map(({ at, ...c }) => c) });
      queue.splice(0, batch.length);
      saveError = '';
    } catch (e) {
      console.error(e);
      if (e.status === 0 || e.status >= 500) {
        saveError = '저장하지 못했어요. 인터넷이 연결되면 다시 저장할게요.';
        retry = true;
      } else {
        // 서버가 거절한 기록은 버린다 (계속 막혀 있지 않게)
        queue.splice(0, batch.length);
        ctx.toast(e.message || '기록을 저장하지 못했어요.');
      }
    }
    saveQueue();
    saving = false;
    ctx.bump();
    rebuild();
    ctx.rerender();
    await ctx.refresh();
    if (queue.length) flushTimer = setTimeout(flush, retry ? 5000 : 0);
  }

  window.addEventListener('online', () => flush());
  if (queue.length) setTimeout(flush, 1000);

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
      h('div', null, h('b', { class: 'c-T' }, c.T), h('span', null, '△ 헷갈림')),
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
          h('span', { class: 'ox-card-title' }, `${ser.name} ${X.subjectById(sub).name}`),
          st.solved ? h('span', { class: 'ox-acc' }, `정답률 ${X.accuracy(st)}%`) : null),
        statRow(st),
        st.total ? h('div', { class: 'ox-progress' },
          h('div', { class: 'ox-bar' }, h('i', { style: `width:${Math.min(100, Math.round((st.solved * 100) / st.total))}%` })),
          h('span', null, `${st.total}문제 중 ${st.solved}문제 기록`)) : null),
      h('section', { class: 'ox-card flush' },
        listRow({ title: '다시 볼 문제', sub: `${ser.name}에서 ✕·△로 남은 문제`, right: review ? `${review}문제` : '없음', onclick: () => go('review', { filter: ser.id }) }),
        listRow({ title: '날짜별 기록', sub: '언제 몇 문제 풀었는지', onclick: () => go('days', { filter: ser.id }) })),
      h('div', { class: 'ox-section' }, '단원'),
    );
    if (info.units.length) {
      out.push(h('section', { class: 'ox-card flush' }, info.units.map((u) => {
        const us = X.unitStats(idx, book, u.id);
        const parts = [us.total ? `${us.solved}/${us.total}` : '문제 수를 아직 안 적었어요'];
        if (us.X) parts.push(`✕ ${us.X}`);
        if (us.T) parts.push(`△ ${us.T}`);
        return listRow({
          title: u.name, sub: parts.join(' · '),
          right: us.total && us.solved === us.total ? '완료' : null,
          onclick: () => go('unit', { unit: u.id }),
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
    if (ro) out.push(h('p', { class: 'ox-note' }, 'O/X는 학생이 직접 기록해요. 부모님 모드에서는 볼 수만 있어요.'));
    return out;
  }

  // ---------- 단원: 번호 칸에 찍기 ----------

  function tapCell(b, u, s, n) {
    if (readOnly()) return;
    const p = X.problem(idx, b, u, s, n);
    const cur = p ? p.tries[0].res : '';
    const clear = !ui.brush || cur === ui.brush;
    if (clear) {
      if (!p) return;
      if (p.tries.length > 1 && !window.confirm(`${n}번은 다시 본 기록이 있어요. 지우면 그 기록도 같이 지워져요. 지울까요?`)) return;
      change([{ t: 'mark', book: b, unit: u, step: s, num: n, round: 0, res: null }]);
      return;
    }
    change([{ t: 'mark', book: b, unit: u, step: s, num: n, round: 0, res: ui.brush, date: p ? p.tries[0].date : recDate() }]);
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
      `${st.solved}/${st.total}`, st.X ? ` · ✕ ${st.X}` : '', st.T ? ` · △ ${st.T}` : '', st.O ? ` · ○ ${st.O}` : ''));

    const grid = h('div', { class: 'ox-grid' });
    for (const n of X.stepNums(info)) {
      const p = X.problem(idx, b, u, s, n);
      const res = p ? p.tries[0].res : '';
      const again = p && p.tries.length > 1;
      const inner = [
        h('span', { class: 'ox-n' }, n),
        res ? markEl(res) : h('span', { class: 'mk mk-none' }, ''),
        again ? h('span', { class: `ox-again mk-${p.tries[p.tries.length - 1].res}`, title: '다시 본 문제' }) : null,
      ];
      const label = `${n}번 ${res ? X.MARK_NAME[res] : '기록 없음'}`;
      grid.append(ro
        ? h('div', { class: `ox-cell r-${res || 'none'}`, 'aria-label': label }, inner)
        : h('button', { class: `ox-cell r-${res || 'none'}`, type: 'button', 'aria-label': label, 'data-num': n, onclick: () => tapCell(b, u, s, n) }, inner));
    }
    card.append(grid);

    if (!ro) {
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
          onchange: (e) => { if (e.target.value && e.target.value <= ctx.today()) { ui.date = e.target.value; ctx.rerender(); } },
        }),
        h('b', null, L.formatDate(recDate()))));
    }
    for (const s of X.stepNos(b)) out.push(stepCard(b, u, s));
    if (ro) {
      out.push(h('p', { class: 'ox-note' }, 'O/X는 학생이 직접 기록해요. 부모님 모드에서는 볼 수만 있어요.'));
    } else {
      out.push(h('p', { class: 'ox-note' }, '아래에서 표시를 고르고 번호를 누르세요. 같은 표시를 한 번 더 누르면 지워져요. 누르는 대로 바로 저장돼요.'));
      out.push(h('div', { class: 'ox-brushbar', role: 'radiogroup', 'aria-label': '찍을 표시' },
        BRUSHES.map((br) => h('button', {
          type: 'button', role: 'radio', class: `ox-brush${ui.brush === br.res ? ' on' : ''} b-${br.res || 'E'}`,
          'aria-checked': ui.brush === br.res ? 'true' : 'false',
          onclick: () => { ui.brush = br.res; ctx.rerender(); },
        }, h('span', { class: 'ox-brush-mk' }, br.res ? X.MARK[br.res] : '⌫'), h('span', null, br.label)))));
    }
    return out;
  }

  // ---------- 다시 볼 문제 ----------

  function recordAgain(p, res) {
    const c = { t: 'mark', book: p.book, unit: p.unit, step: p.step, num: p.num, round: X.nextRound(p), res, date: ctx.today() };
    change([c]);
    const where = `${unitName(p.book, p.unit)} ${stepName(p.book, p.step)} ${p.num}번`;
    ctx.toast(res === 'O' ? `${where}: ○ 이제 목록에서 빠져요.` : `${where}: ${X.MARK[res]} 남겼어요.`, 4000, {
      label: '되돌리기', fn: () => change([{ ...c, res: null }]),
    });
  }

  function historyEl(p) {
    return h('span', { class: 'ox-hist' }, p.tries.map((t, i) => [
      i ? h('span', { class: 'ox-arrow' }, '→') : null,
      h('span', { class: 'ox-try' }, markEl(t.res, 'sm'), ` ${L.formatShort(t.date).replace(/ \(.\)$/, '')}`),
    ]));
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
            type: 'button', class: `ox-pick p-${res}`, 'aria-label': X.MARK_NAME[res], onclick: () => recordAgain(p, res),
          }, X.MARK[res])))));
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
    const sum = list.reduce((a, d) => ({ solved: a.solved + d.solved, X: a.X + d.X, T: a.T + d.T, O: a.O + d.O }), { solved: 0, X: 0, T: 0, O: 0 });
    out.push(h('p', { class: 'ox-lead' }, `${list.length}일 동안 ${sum.solved}문제 · ✕ ${sum.X} · △ ${sum.T}`));
    out.push(h('section', { class: 'ox-card flush' }, list.map((d) => h('div', { class: 'ox-day' },
      h('span', { class: 'ox-day-d' }, L.formatShort(d.date)),
      h('span', { class: 'ox-day-n' }, `${d.solved}문제`),
      h('span', { class: 'ox-day-r' }, d.X ? h('span', { class: 'c-X' }, `✕ ${d.X}`) : null, d.T ? h('span', { class: 'c-T' }, `△ ${d.T}`) : null,
        !d.X && !d.T ? h('span', { class: 'c-O' }, '다 맞음') : null),
      h('span', { class: 'ox-day-p' }, `${X.accuracy(d)}%`)))));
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
    return { id: d.id, name: d.name, subjects: d.subjects, sections: d.sections, units: d.units };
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
      secCard.append(h('div', { class: 'ox-editrow' },
        h('span', { class: 'ox-editno' }, i + 1),
        textInput({ value: name, placeholder: `구분 ${i + 1}`, maxLength: X.SECTION_MAX, label: `구분 ${i + 1} 이름`, onInput: (v) => { d.sections[i] = v; } }),
        lastOne ? h('button', {
          type: 'button', class: 'ox-del', 'aria-label': '이 구분 빼기',
          onclick: () => {
            if (d.id && d.subjects.some((sub) => solvedIn(X.bookId(d.id, sub), null, i + 1))
              && !window.confirm(`'${name}' 구분에 기록이 있어요. 빼면 기록이 안 보이게 돼요(다시 늘리면 돌아와요). 뺄까요?`)) return;
            d.sections.pop();
            ctx.rerender();
          },
        }, '×') : h('span', { class: 'ox-del-space' })));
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

  function render(area) {
    area.textContent = '';
    const screens = { home: homeScreen, unit: unitScreen, review: reviewScreen, days: daysScreen, edit: editScreen };
    const kids = (screens[ui.screen] || homeScreen)();
    area.append(h('div', { class: `ox ox-${ui.screen}` }, kids));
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
    return h('span', { class: 'ox-taskline' }, info,
      h('button', {
        class: 'ox-taskbtn', type: 'button',
        onclick: () => {
          if (m.book) ui.subjects[m.series] = X.parseBook(m.book).subject;
          Object.assign(ui, { screen: 'home', unit: null, from: date, date, series: m.series, draft: null });
          ctx.openTab();
        },
      }, 'O/X 기록 ›'));
  }

  function leaveFrom() { ui.from = null; ui.date = null; }

  return { setRaw, render, taskLine, leaveFrom, flush, pending: () => queue.length };
}
