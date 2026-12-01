// 수분감 O/△/X 기록 계산 (브라우저·서버 공용, 화면과 무관한 순수 함수)
//
// 서버가 주는 원본:
//   steps: [[book, unit, step, count, start], ...]              STEP별 문제 수와 시작 번호
//   marks: [[book, unit, step, num, round, res, date, at], ...]  round 0 = 처음 푼 결과, 1부터 = 다시 본 결과
// res: 'O' 맞음, 'T' 헷갈림(△), 'X' 틀림

import { BOOKS, STEPS } from './books.js';

export const RESULTS = ['O', 'T', 'X'];
export const MARK = { O: '○', T: '△', X: '✕' };
export const MARK_NAME = { O: '맞음', T: '헷갈림', X: '틀림' };
export const MAX_COUNT = 300;
export const ID_RE = /^[a-z0-9-]{1,20}$/;

export const bookById = (id) => BOOKS.find((b) => b.id === id) || null;
export const unitOf = (book, unit) => (bookById(book)?.units || []).find((u) => u.id === unit) || null;

const ukey = (b, u) => `${b}/${u}`;
const pkey = (b, u, s, n) => `${b}/${u}/${s}/${n}`;

/** 진도표 할 일 글에서 수분감 책 찾기. 수분감이 아니면 null, 책을 모르면 '' */
export function matchBook(...texts) {
  const s = texts.filter(Boolean).join(' ').replace(/\s+/g, '');
  if (!s.includes('수분감')) return null;
  const hit = BOOKS.find((b) => b.match.some((w) => s.includes(w)));
  return hit ? hit.id : '';
}

/** 아직 서버에 안 간 변경을 원본에 덮어쓴다 */
export function applyChanges(raw, changes = []) {
  const steps = new Map((raw.steps || []).map((r) => [`${r[0]}/${r[1]}/${r[2]}`, r]));
  const marks = new Map((raw.marks || []).map((r) => [`${pkey(r[0], r[1], r[2], r[3])}/${r[4]}`, r]));
  for (const c of changes) {
    if (c.t === 'step') {
      steps.set(`${c.book}/${c.unit}/${c.step}`, [c.book, c.unit, c.step, c.count, c.start]);
    } else if (c.t === 'mark') {
      const base = pkey(c.book, c.unit, c.step, c.num);
      if (c.res) {
        marks.set(`${base}/${c.round}`, [c.book, c.unit, c.step, c.num, c.round, c.res, c.date, c.at || 0]);
      } else if (c.round === 0) {
        // 처음 기록을 지우면 다시 본 기록도 같이 지운다
        for (const k of [...marks.keys()]) if (k.startsWith(`${base}/`)) marks.delete(k);
      } else {
        marks.delete(`${base}/${c.round}`);
      }
    }
  }
  return { steps: [...steps.values()], marks: [...marks.values()] };
}

export function buildIndex(raw = {}) {
  const steps = new Map();
  for (const [b, u, s, count, start] of raw.steps || []) {
    const k = ukey(b, u);
    if (!steps.has(k)) steps.set(k, {});
    steps.get(k)[s] = { count, start };
  }
  const probs = new Map();
  for (const [b, u, s, n, round, res, date, at] of raw.marks || []) {
    const k = pkey(b, u, s, n);
    if (!probs.has(k)) probs.set(k, { book: b, unit: u, step: s, num: n, tries: [] });
    probs.get(k).tries.push({ round, res, date, at });
  }
  for (const p of probs.values()) p.tries.sort((a, b) => a.round - b.round);
  return { steps, probs };
}

export function stepInfo(idx, b, u, s) {
  return (idx.steps.get(ukey(b, u)) || {})[s] || { count: 0, start: 1 };
}

export function stepNums(info) {
  return Array.from({ length: info.count }, (_, i) => info.start + i);
}

/** 한 문제의 기록 (없으면 null). 처음 푼 기록이 없으면 없는 것으로 본다 */
export function problem(idx, b, u, s, n) {
  const p = idx.probs.get(pkey(b, u, s, n));
  return p && p.tries[0] && p.tries[0].round === 0 ? p : null;
}

function inRange(idx, p) {
  const info = stepInfo(idx, p.book, p.unit, p.step);
  return p.num >= info.start && p.num < info.start + info.count;
}

/** 지금 목차·문제 수 안에 있는 기록만 (문제 수를 줄였거나 목차에서 빠진 단원의 기록은 세지 않음) */
function* liveProblems(idx) {
  for (const p of idx.probs.values()) {
    if (p.tries[0]?.round !== 0) continue;
    if (!unitOf(p.book, p.unit) || !inRange(idx, p)) continue;
    yield p;
  }
}

const emptyCount = () => ({ solved: 0, O: 0, T: 0, X: 0 });
function add(c, res) { c.solved++; c[res]++; }
export function accuracy(c) { return c.solved ? Math.round((c.O * 100) / c.solved) : 0; }

/** 단원 하나: STEP별 문제 수·푼 수·결과 */
export function unitStats(idx, b, u) {
  const out = { total: 0, ...emptyCount(), steps: {} };
  for (const s of STEPS) {
    const info = stepInfo(idx, b, u, s);
    const c = { total: info.count, ...emptyCount() };
    for (const n of stepNums(info)) {
      const p = problem(idx, b, u, s, n);
      if (p) { add(c, p.tries[0].res); add(out, p.tries[0].res); }
    }
    out.total += info.count;
    out.steps[s] = c;
  }
  return out;
}

export function bookStats(idx, b) {
  const out = { total: 0, ...emptyCount() };
  for (const u of bookById(b)?.units || []) {
    const st = unitStats(idx, b, u.id);
    out.total += st.total;
    for (const k of ['solved', 'O', 'T', 'X']) out[k] += st[k];
  }
  return out;
}

/** 그날 처음 푼 문제 (book을 주면 그 책만) */
export function dayStats(idx, date, book = null) {
  const c = emptyCount();
  for (const p of liveProblems(idx)) {
    if (p.tries[0].date === date && (!book || p.book === book)) add(c, p.tries[0].res);
  }
  return c;
}

/** 날짜별로 처음 푼 문제 수 (최근 날짜가 위) */
export function dateList(idx, book = null) {
  const m = new Map();
  for (const p of liveProblems(idx)) {
    if (book && p.book !== book) continue;
    const d = p.tries[0].date;
    if (!m.has(d)) m.set(d, { date: d, ...emptyCount() });
    add(m.get(d), p.tries[0].res);
  }
  return [...m.values()].sort((a, b) => (a.date < b.date ? 1 : -1));
}

const order = (p) => {
  const bi = BOOKS.findIndex((b) => b.id === p.book);
  const ui = (BOOKS[bi]?.units || []).findIndex((u) => u.id === p.unit);
  return [bi, ui, p.step, p.num];
};

/**
 * 다시 볼 문제: 가장 최근 결과가 ✕나 △인 문제.
 * 오래전에 틀린 문제가 위로 온다. book을 주면 그 책만.
 */
export function reviewItems(idx, book = null) {
  const out = [];
  for (const p of liveProblems(idx)) {
    if (book && p.book !== book) continue;
    const last = p.tries[p.tries.length - 1];
    if (last.res === 'O') continue;
    out.push({ ...p, last });
  }
  return out.sort((a, b) => {
    if (a.last.date !== b.last.date) return a.last.date < b.last.date ? -1 : 1;
    const oa = order(a); const ob = order(b);
    for (let i = 0; i < oa.length; i++) if (oa[i] !== ob[i]) return oa[i] - ob[i];
    return 0;
  });
}

/** 다시 본 결과를 남길 다음 회차 */
export function nextRound(p) {
  return p ? p.tries[p.tries.length - 1].round + 1 : 0;
}

/** 다시 본 기록까지 모두 센 것 (✕였다가 다시 보고 ○가 된 문제 수) */
export function reviewedStats(idx, book = null) {
  let fixed = 0;
  let reviewed = 0;
  for (const p of liveProblems(idx)) {
    if (book && p.book !== book) continue;
    if (p.tries.length > 1) {
      reviewed++;
      if (p.tries[p.tries.length - 1].res === 'O') fixed++;
    }
  }
  return { reviewed, fixed };
}
