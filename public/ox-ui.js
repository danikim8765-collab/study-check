// 수분감 O/△/X 기록 화면 (오답 탭 + 할 일 화면의 수분감 항목)
// 부모님 체크와는 완전히 따로 움직인다: 다른 표(ox_*)에 저장하고, 부모님 모드에서는 볼 수만 있다.

import * as L from './logic.js';
import * as X from './ox.js';
import { BOOKS, STEPS } from './books.js';

const QUEUE_KEY = 'studycheck.oxQueue';
const BRUSHES = [
  { res: 'X', label: '틀림' },
  { res: 'T', label: '헷갈림' },
  { res: 'O', label: '맞음' },
  { res: '', label: '지우기' },
];

/**
 * ctx: { h, api, toast, isParent(), today(), rerender(), refresh(), bump(), goDay(date) }
 */
export function createOx(ctx) {
  const { h } = ctx;
  let raw = { steps: [], marks: [] };
  let queue = loadQueue();
  let idx = X.buildIndex(X.applyChanges(raw, queue));
  let saving = false;
  let saveError = '';
  let flushTimer = null;

  const ui = {
    screen: 'home',          // home | unit | review | days
    book: BOOKS[0].id,
    filter: '',              // 다시 보기·날짜별: '' = 전체
    unit: null,
    date: null,              // 기록하는 날 (null = 오늘)
    from: null,              // 할 일 화면에서 왔으면 그 날짜
    brush: 'X',
    fillTo: {},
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
    raw = ox || { steps: [], marks: [] };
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
  const bookName = (id) => X.bookById(id)?.name || '';
  const unitName = (b, u) => X.unitOf(b, u)?.name || '';
  const markEl = (res, cls = '') => h('span', { class: `mk mk-${res} ${cls}` }, X.MARK[res]);

  function topBar(title, onBack) {
    return h('div', { class: 'ox-top' },
      h('button', { class: 'ox-back', type: 'button', 'aria-label': '뒤로', onclick: onBack }, '‹'),
      h('span', { class: 'ox-top-title' }, title),
      saveBadge());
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

  const bookItems = () => BOOKS.map((b) => ({ id: b.id, label: b.short }));
  const filterItems = () => [{ id: '', label: '전체' }, ...bookItems()];

  function go(screen, extra = {}) {
    Object.assign(ui, { screen }, extra);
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

  function listRow({ title, sub, right, onclick }) {
    return h('button', { class: 'ox-row', type: 'button', onclick },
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
    const book = X.bookById(ui.book);
    const st = X.bookStats(idx, ui.book);
    const review = X.reviewItems(idx, ui.book).length;
    const units = book.units;
    return [
      fromBanner(),
      h('h1', { class: 'ox-h1' }, '수분감 오답'),
      seg(bookItems(), ui.book, (id) => { ui.book = id; ctx.rerender(); }),
      h('section', { class: 'ox-card' },
        h('div', { class: 'ox-card-head' },
          h('span', { class: 'ox-card-title' }, book.name),
          st.solved ? h('span', { class: 'ox-acc' }, `정답률 ${X.accuracy(st)}%`) : null),
        statRow(st),
        st.total ? h('div', { class: 'ox-progress' },
          h('div', { class: 'ox-bar' }, h('i', { style: `width:${Math.min(100, Math.round((st.solved * 100) / st.total))}%` })),
          h('span', null, `${st.total}문제 중 ${st.solved}문제 기록`)) : null),
      h('section', { class: 'ox-card flush' },
        listRow({ title: '다시 볼 문제', sub: '✕·△로 남은 문제', right: review ? `${review}문제` : '없음', onclick: () => go('review', { filter: ui.book }) }),
        listRow({ title: '날짜별 기록', sub: '언제 몇 문제 풀었는지', onclick: () => go('days', { filter: ui.book }) })),
      h('div', { class: 'ox-section' }, '단원'),
      units.length
        ? h('section', { class: 'ox-card flush' }, units.map((u) => {
          const us = X.unitStats(idx, ui.book, u.id);
          const parts = [];
          if (!us.total) parts.push('문제 수를 아직 안 적었어요');
          else parts.push(`${us.solved}/${us.total}`);
          if (us.X) parts.push(`✕ ${us.X}`);
          if (us.T) parts.push(`△ ${us.T}`);
          return listRow({
            title: u.name,
            sub: parts.join(' · '),
            right: us.total && us.solved === us.total ? '완료' : null,
            onclick: () => go('unit', { unit: u.id }),
          });
        }))
        : h('section', { class: 'ox-card ox-empty' },
          h('b', null, '단원 목록을 준비하고 있어요'),
          h('p', null, '목차가 들어오면 여기에 단원이 생겨요. 그다음 단원마다 STEP 1·2 문제 수를 적으면 번호가 깔려요.')),
      readOnly() ? h('p', { class: 'ox-note' }, 'O/X는 학생이 직접 기록해요. 부모님 모드에서는 볼 수만 있어요.') : null,
    ];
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
    const setStep = (patch) => change([{ t: 'step', book: b, unit: u, step: s, count: info.count, start: info.start, ...patch }]);
    const fkey = `${b}/${u}/${s}`;
    const last = info.start + info.count - 1;
    const fillTo = Math.min(Math.max(ui.fillTo[fkey] ?? last, info.start), last);

    const card = h('section', { class: 'ox-card' },
      h('div', { class: 'ox-card-head' },
        h('span', { class: 'ox-card-title' }, `STEP ${s}`),
        ro
          ? h('span', { class: 'ox-muted' }, info.count ? `${info.count}문제` : '문제 수 미입력')
          : h('label', { class: 'ox-count' }, '문제 수',
            numInput({ value: info.count, min: 0, max: X.MAX_COUNT, label: `STEP ${s} 문제 수`, onSet: (v) => setStep({ count: v }) }))),
    );
    if (!info.count) {
      card.append(h('p', { class: 'ox-hint' }, ro ? '아직 문제 수를 적지 않았어요.' : `책에서 STEP ${s} 문제가 몇 개인지 보고 적어 주세요. 번호 칸이 깔려요.`));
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
    const b = ui.book;
    const u = ui.unit;
    if (!X.unitOf(b, u)) { ui.screen = 'home'; return homeScreen(); }
    const ro = readOnly();
    const out = [
      topBar(bookName(b), () => go('home', { unit: null })),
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
    for (const s of STEPS) out.push(stepCard(b, u, s));
    if (ro) {
      out.push(h('p', { class: 'ox-note' }, 'O/X는 학생이 직접 기록해요. 부모님 모드에서는 볼 수만 있어요.'));
    } else {
      out.push(h('p', { class: 'ox-note' }, '아래에서 표시를 고르고 번호를 누르세요. 같은 표시를 한 번 더 누르면 지워져요. 누르는 대로 바로 저장돼요.'));
      out.push(h('div', { class: 'ox-brushbar', role: 'radiogroup', 'aria-label': '찍을 표시' },
        BRUSHES.map((br) => h('button', {
          type: 'button', role: 'radio', class: `ox-brush${ui.brush === br.res ? ' on' : ''} b-${br.res || 'E'}`,
          'aria-checked': ui.brush === br.res ? 'true' : 'false',
          onclick: () => { ui.brush = br.res; ctx.rerender(); },
        }, br.res ? h('span', { class: 'ox-brush-mk' }, X.MARK[br.res]) : h('span', { class: 'ox-brush-mk' }, '⌫'), h('span', null, br.label)))));
    }
    return out;
  }

  // ---------- 다시 볼 문제 ----------

  function recordAgain(p, res) {
    const c = { t: 'mark', book: p.book, unit: p.unit, step: p.step, num: p.num, round: X.nextRound(p), res, date: ctx.today() };
    change([c]);
    const where = `${unitName(p.book, p.unit)} STEP ${p.step} ${p.num}번`;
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

  function reviewScreen() {
    const items = X.reviewItems(idx, ui.filter || null);
    const ro = readOnly();
    const rs = X.reviewedStats(idx, ui.filter || null);
    const out = [
      topBar('수분감 오답', () => go('home')),
      h('h1', { class: 'ox-h1' }, '다시 볼 문제'),
      seg(filterItems(), ui.filter, (id) => { ui.filter = id; if (id) ui.book = id; ctx.rerender(); }, 'wide'),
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
        out.push(h('div', { class: 'ox-section' }, `${ui.filter ? '' : `${X.bookById(p.book).short} · `}${unitName(p.book, p.unit)}`));
        card = h('section', { class: 'ox-card flush' });
        out.push(card);
      }
      const days = L.dayDiff(p.last.date, ctx.today());
      card.append(h('div', { class: 'ox-rv' },
        h('div', { class: 'ox-rv-main' },
          h('span', { class: 'ox-rv-title' }, `STEP ${p.step} · ${p.num}번`, h('span', { class: 'ox-rv-ago' }, days <= 0 ? '오늘' : `${days}일 전`)),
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
    const list = X.dateList(idx, ui.filter || null);
    const out = [
      topBar('수분감 오답', () => go('home')),
      h('h1', { class: 'ox-h1' }, '날짜별 기록'),
      seg(filterItems(), ui.filter, (id) => { ui.filter = id; if (id) ui.book = id; ctx.rerender(); }, 'wide'),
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

  // ---------- 바깥에 내보내는 것 ----------

  function render(area) {
    area.textContent = '';
    const screens = { home: homeScreen, unit: unitScreen, review: reviewScreen, days: daysScreen };
    const kids = (screens[ui.screen] || homeScreen)();
    area.append(h('div', { class: `ox ox-${ui.screen}` }, kids));
  }

  /** 할 일 화면의 수분감 항목에 붙는 그날 기록 줄 */
  function taskLine(task, date, { asText = false } = {}) {
    const book = X.matchBook(task.s, task.t);
    if (book === null) return null;
    const c = X.dayStats(idx, date, book || null);
    const text = c.solved
      ? [`이날 푼 문제 ${c.solved}`, c.X ? ` · ✕ ${c.X}` : '', c.T ? ` · △ ${c.T}` : '']
      : ['이날 기록한 문제 없음'];
    const info = h('span', { class: 'ox-taskinfo' }, text);
    if (asText || readOnly() || date > ctx.today()) return h('span', { class: 'ox-taskline' }, info);
    return h('span', { class: 'ox-taskline' }, info,
      h('button', {
        class: 'ox-taskbtn', type: 'button',
        onclick: () => {
          Object.assign(ui, { screen: 'home', unit: null, from: date, date, book: book || ui.book });
          ctx.openTab();
        },
      }, 'O/X 기록 ›'));
  }

  function leaveFrom() { ui.from = null; ui.date = null; }

  return { setRaw, render, taskLine, leaveFrom, flush, pending: () => queue.length };
}
