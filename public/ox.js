// 오답 O/△/X 기록 계산 (브라우저·서버 공용, 화면과 무관한 순수 함수)
//
// '책' = 시리즈 + 과목 한 권. 기록에서는 '시리즈id-과목id' (예: 'sbg-algebra')로 부른다.
//
// 서버가 주는 원본:
//   books: [{ id, name, subjects, sections, units, times?, createdAt }]    학생이 추가한 책
//   steps: [[book, unit, step, count, start], ...]                 구분(step)별 문제 수와 시작 번호
//   marks: [[book, unit, step, num, round, res, date, at, ans?], ...]  round 0 = 처음 푼 결과, 1부터 = 다시 본 결과
//          ans = 내가 쓴 답 (정답 자동 채점으로 기록했을 때. 학생 로그인한 폰에만 온다)
//   keyed: [[book, unit, step, n], ...]                            정답이 들어 있는 구분과 정답 수
//   modes: [[book, mode], ...]                                     책마다 채점 방식 ('auto' 내 답 넣어 채점 | 'ox' ○✕만). 없으면 'auto'
// 정답(학생 로그인한 폰에만): [[book, unit, step, num, kind, answer], ...]  kind 'c' 객관식(1~5) | 'n' 단답형
// step: 구분 순서 (1부터. 수분감은 1 = STEP 1, 2 = STEP 2)
// res: 'O' ○ 맞음, 'S' ★ 틀렸다가 다시 풀어 맞힘, 'T' △ 반만 맞음·풀다 말았음, 'X' ✕ 틀림 (처음부터 몰랐던 문제도). 정답률은 내지 않음

import { SERIES, SUBJECTS, DEFAULT_SECTIONS, MAX_SECTIONS } from './books.js';

export const RESULTS = ['O', 'S', 'T', 'X'];
export const MODES = ['auto', 'ox'];
export const MARK = { O: '○', S: '★', T: '△', X: '✕' };
export const MARK_NAME = { O: '맞음', S: '다시 풀어 맞힘', T: '반만 맞음', X: '틀림' };
export const MAX_COUNT = 300;
export const ID_RE = /^[a-z0-9-]{1,20}$/;
export const SERIES_ID_RE = /^[a-z0-9]{1,12}$/;
export const ANS_RE = /^[0-9]{1,4}(?:\.[0-9]{1,2})?$/; // 단답형 답: 정수 네 자리까지, 소수는 소수점 아래 두 자리까지 (24.75)
export const NOTE_ID_RE = /^[a-z0-9]{6,24}$/;
export const NOTE_MAX = 500; // 코멘트 한 개 글자 수
export const CIRCLED = ['', '①', '②', '③', '④', '⑤'];
export const BOOK_ID_RE = new RegExp(`^[a-z0-9]{1,12}-(${SUBJECTS.map((s) => s.id).join('|')})$`);
export { SUBJECTS, MAX_SECTIONS, DEFAULT_SECTIONS };

// ---------- 책 목록 (기본 + 학생이 추가한 책) ----------

let custom = [];

/** 서버에서 받은 '추가한 책' 목록을 반영 */
export function setCustomSeries(list = []) {
  custom = list.map((b) => ({ ...b, custom: true, match: [b.name] }));
}

export const allSeries = () => [...SERIES, ...custom];
export const seriesById = (id) => allSeries().find((s) => s.id === id) || null;
export const subjectById = (id) => SUBJECTS.find((s) => s.id === id) || null;
export const isBuiltin = (id) => SERIES.some((s) => s.id === id);

export const bookId = (series, subject) => `${series}-${subject}`;
export function parseBook(id) {
  const i = String(id).lastIndexOf('-');
  return { series: id.slice(0, i), subject: id.slice(i + 1) };
}

/** 책 한 권 (시리즈에 그 과목이 없으면 null) */
export function bookInfo(id) {
  const { series, subject } = parseBook(id);
  const s = seriesById(series);
  const sub = subjectById(subject);
  if (!s || !sub || !s.subjects.includes(subject)) return null;
  return { id, series: s, subject: sub, sections: s.sections?.length ? s.sections : DEFAULT_SECTIONS, units: (s.units || {})[subject] || [] };
}

export const bookLabel = (id) => {
  const b = bookInfo(id);
  return b ? `${b.series.name} ${b.subject.short}` : '';
};
export const sectionsOf = (id) => bookInfo(id)?.sections || [];

// 문제 타이머에서 고를 수 있는 것과 처음 설정 [한 문제(분), 더 하기(분), 몇 문제마다 답을 넣나]
export const TIMER_LIMITS = [3, 5, 7, 10, 15, 20];
export const TIMER_EXTRAS = [3, 5, 10]; // 문제마다 한 번만 더 받는 시간
export const TIMER_EVERY = [1, 5];      // 한 문제마다 | 다섯 문제마다 한꺼번에
/** 구분마다 설정을 채운다. 안 정한 건 10분·5분, 답은 단계가 나뉜 책의 첫 구분만 한 문제마다 */
export const cleanTimes = (sections, times) => sections.map((_, i) => {
  const t = Array.isArray(times) ? times[i] : null;
  const pick = (list, v, or) => (list.includes(v) ? v : or);
  return [pick(TIMER_LIMITS, t?.[0], 10), pick(TIMER_EXTRAS, t?.[1], 5), pick(TIMER_EVERY, t?.[2], i === 0 && sections.length > 1 ? 1 : 5)];
});
/** 이 책 이 구분의 처음 설정 */
export const timeOf = (id, step) => cleanTimes(sectionsOf(id), bookInfo(id)?.series.times)[step - 1] || [10, 5, 5];

export const stepNos = (id) => sectionsOf(id).map((_, i) => i + 1);
export const unitOf = (book, unit) => (bookInfo(book)?.units || []).find((u) => u.id === unit) || null;

const norm = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();

/** 띄어쓰기를 없앤 글 s와, 원래 글에서 띄어쓰기가 있던 자리(gap: 그 글자 바로 뒤에 띄어쓰기가 있었다) */
function squeeze(text) {
  let s = '';
  const gap = new Set();
  for (const ch of String(text || '').toLowerCase()) {
    if (/\s/.test(ch)) { if (s) gap.add(s.length - 1); } else s += ch;
  }
  return { s, gap };
}

/**
 * 글 s 안에서 낱말 w의 위치 (-1 = 없음). 숫자로 끝나는 낱말은 바로 뒤에 숫자가 붙어 있으면 안 맞는다 ('드릴제로1' ≠ '드릴제로12').
 * 띄어쓰기를 두고 숫자가 오면 다른 낱말이다 ('드릴제로2 3단원'의 3은 2권의 일부가 아니다).
 */
function findWord(s, w, gap = new Set()) {
  if (!w) return -1;
  if (!/\d$/.test(w)) return s.indexOf(w);
  for (let i = s.indexOf(w); i >= 0; i = s.indexOf(w, i + 1)) {
    if (!/\d/.test(s[i + w.length] || '') || gap.has(i + w.length - 1)) return i;
  }
  return -1;
}

/**
 * 진도표 할 일 글에서 책 찾기.
 * 아무 책도 아니면 null, 책(시리즈)만 알면 { series, book: null }, 과목까지 알면 { series, book }.
 * 이름이 긴 책부터 본다 (예: '수분감 확통'이라는 책을 추가했으면 '수분감'보다 먼저).
 */
export function matchBook(...texts) {
  const { s, gap } = squeeze(texts.filter(Boolean).join(' '));
  const cands = allSeries()
    .flatMap((ser) => ser.match.map((w) => ({ ser, w: norm(w) })))
    .map((c) => ({ ...c, at: findWord(s, c.w, gap) }))
    .filter((c) => c.at >= 0)
    .sort((a, b) => b.w.length - a.w.length);
  if (!cands.length) return null;
  const { ser, w, at } = cands[0];
  const rest = s.slice(0, at) + s.slice(at + w.length);
  if (ser.subjects.length === 1) return { series: ser.id, book: bookId(ser.id, ser.subjects[0]) };
  const sub = SUBJECTS.find((x) => ser.subjects.includes(x.id) && x.match.some((w) => rest.includes(norm(w))));
  return { series: ser.id, book: sub ? bookId(ser.id, sub.id) : null };
}

/**
 * 할 일 글에서 그 책의 단원 찾기 (없으면 null).
 * 단원 이름이 들어 있거나 ('확률의 계산'), 번호로 적었으면 ('Ch.3', 'Chapter 3', '챕터 3', '주제 3', '3단원', '3장') 그 단원.
 * 번호는 단원 이름 앞 번호(주제3, Ch.3)가 있으면 그것, 없으면 목차 순서다. '2~3단원'처럼 범위면 앞 번호.
 */
export function matchUnit(book, ...texts) {
  const units = bookInfo(book)?.units || [];
  if (!units.length) return null;
  const raw = texts.filter(Boolean).join(' ');
  // 번호를 또렷하게 적었으면('주제 4', 'Ch.3', '3단원') 그것이 먼저다. ('주제 4 (확률의 계산 복습)'에서 이름 쪽 주제3을 잡지 않게)
  // 번호가 없거나 그 번호의 단원이 없으면 단원 이름으로 찾는다
  const byNum = unitByNumber(units, raw);
  if (byNum) return byNum;
  const s = norm(raw);
  const named = units
    .map((u) => ({ u, w: norm(u.name.replace(/^\s*(chapter|ch|주제)\s*\.?\s*\d+\s*[.:)]?\s*/i, '')) }))
    .filter((c) => c.w.length >= 2 && s.includes(c.w))
    .sort((a, b) => b.w.length - a.w.length);
  return named.length ? named[0].u.id : null;
}

/** 할 일 글에 적힌 단원 번호로 단원 찾기 (없으면 null). 영문 'ch'는 낱말 앞에서만 ('lunch 2'의 ch는 아님). '2장 풀기'·'2장씩'의 장은 종이 장수다 */
function unitByNumber(units, raw) {
  // 뒤돌아보기((?<!…))는 쓰지 않는다: iOS 16.3 이하에서는 문법 오류라 앱 전체가 안 열린다
  const m = raw.match(/(?:(?:^|[^a-z])(?:chapter|ch)|챕터|주제)\s*\.?\s*(\d{1,2})(?!\d)/i)
    || raw.match(/(?:^|\D)(\d{1,2})\s*(?:[~\-–]\s*\d{1,2}\s*)?(?:단원|챕터|장(?!\s*(?:씩|분량|정도|풀)))/);
  if (!m) return null;
  const n = Number(m[1]);
  // 이름 앞에 번호가 붙은 단원(주제0 순열과 조합, Ch.3 …)이면 그 번호로 찾는다 (주제0부터 시작하는 책이 있어서)
  const numOf = (u) => Number(u.name.match(/^\s*(?:chapter|ch|주제)\s*\.?\s*(\d+)/i)?.[1] ?? -1);
  if (units.some((u) => numOf(u) >= 0)) return units.find((u) => numOf(u) === n)?.id ?? null; // 번호 붙은 단원이면 번호로만 (없는 번호는 null)
  return n >= 1 && n <= units.length ? units[n - 1].id : null;
}

// ---------- 기록 ----------

/** 아직 서버에 안 간 변경을 원본에 덮어쓴다 */
export function applyChanges(raw, changes = []) {
  const steps = new Map((raw.steps || []).map((r) => [`${r[0]}/${r[1]}/${r[2]}`, r]));
  const marks = new Map((raw.marks || []).map((r) => [`${pkey(r[0], r[1], r[2], r[3])}/${r[4]}`, r]));
  const modes = new Map(raw.modes || []);
  const notes = new Map((raw.notes || []).map((r) => [r[0], r]));
  for (const c of changes) {
    if (c.t === 'note') {
      if (c.text == null) notes.delete(c.id);
      else notes.set(c.id, [c.id, c.book, c.unit, c.step, c.num, c.text, c.date, c.at || 0]);
    } else if (c.t === 'mode') {
      modes.set(c.book, c.mode);
    } else if (c.t === 'step') {
      steps.set(`${c.book}/${c.unit}/${c.step}`, [c.book, c.unit, c.step, c.count, c.start]);
    } else if (c.t === 'mark') {
      const base = pkey(c.book, c.unit, c.step, c.num);
      if (c.res) {
        marks.set(`${base}/${c.round}`, [c.book, c.unit, c.step, c.num, c.round, c.res, c.date, c.at || 0, c.ans ?? null]);
      } else if (c.round === 0) {
        // 처음 기록을 지우면 다시 본 기록도 같이 지운다
        for (const k of [...marks.keys()]) if (k.startsWith(`${base}/`)) marks.delete(k);
      } else {
        marks.delete(`${base}/${c.round}`);
      }
    }
  }
  return { ...raw, steps: [...steps.values()], marks: [...marks.values()], modes: [...modes], notes: [...notes.values()] };
}

const ukey = (b, u) => `${b}/${u}`;
const pkey = (b, u, s, n) => `${b}/${u}/${s}/${n}`;

export function buildIndex(raw = {}) {
  const steps = new Map();
  for (const [b, u, s, count, start] of raw.steps || []) {
    const k = ukey(b, u);
    if (!steps.has(k)) steps.set(k, {});
    steps.get(k)[s] = { count, start };
  }
  const probs = new Map();
  for (const [b, u, s, n, round, res, date, at, ans] of raw.marks || []) {
    const k = pkey(b, u, s, n);
    if (!probs.has(k)) probs.set(k, { book: b, unit: u, step: s, num: n, tries: [] });
    probs.get(k).tries.push({ round, res, date, at, ans: ans ?? null });
  }
  for (const p of probs.values()) p.tries.sort((a, b) => a.round - b.round);
  // 문제별 코멘트 (학생이 남김, 오래된 것부터)
  const notes = new Map();
  for (const [id, b, u, s, n, text, date, at] of raw.notes || []) {
    const k = pkey(b, u, s, n);
    if (!notes.has(k)) notes.set(k, []);
    notes.get(k).push({ id, text, date, at });
  }
  for (const list of notes.values()) list.sort((a, b) => a.at - b.at || (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return { steps, probs, modes: new Map(raw.modes || []), notes };
}

/** 한 문제의 코멘트 목록 (없으면 빈 배열) */
export const notesOf = (idx, b, u, s, n) => idx.notes?.get(pkey(b, u, s, n)) || [];

/** 코멘트 글: 앞뒤 공백·너무 많은 빈 줄 정리 */
export function cleanNote(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** 책의 채점 방식: 'auto' 정답이 있으면 내 답을 넣어 채점 | 'ox' ○✕만 찍기 */
export const bookMode = (idx, b) => (idx.modes?.get(b) === 'ox' ? 'ox' : 'auto');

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

/**
 * 지금 책·단원·구분·문제 수 안에 있는 기록만.
 * (단원이나 구분을 지웠거나, 문제 수를 줄였거나, 책을 지운 경우의 기록은 세지 않음)
 */
function* liveProblems(idx, filter) {
  for (const p of idx.probs.values()) {
    if (p.tries[0]?.round !== 0) continue;
    if (!matches(p, filter)) continue;
    if (!unitOf(p.book, p.unit) || p.step > sectionsOf(p.book).length || !inRange(idx, p)) continue;
    yield p;
  }
}

/** filter: null(전체) | { series } | { book } */
function matches(p, f) {
  if (!f) return true;
  if (f.book) return p.book === f.book;
  if (f.series) return parseBook(p.book).series === f.series;
  return true;
}

const emptyCount = () => ({ solved: 0, O: 0, S: 0, T: 0, X: 0 });
function add(c, res) { c.solved++; c[res]++; }

/** 단원 하나: 구분별 문제 수·푼 수·결과 */
export function unitStats(idx, b, u) {
  const out = { total: 0, ...emptyCount(), steps: {} };
  for (const s of stepNos(b)) {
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
  for (const u of bookInfo(b)?.units || []) {
    const st = unitStats(idx, b, u.id);
    out.total += st.total;
    for (const k of ['solved', 'O', 'S', 'T', 'X']) out[k] += st[k];
  }
  return out;
}

/** 그날 처음 푼 문제 */
export function dayStats(idx, date, filter = null) {
  const c = emptyCount();
  for (const p of liveProblems(idx, filter)) if (p.tries[0].date === date) add(c, p.tries[0].res);
  return c;
}

/** 날짜별로 처음 푼 문제 수 (최근 날짜가 위) */
export function dateList(idx, filter = null) {
  const m = new Map();
  for (const p of liveProblems(idx, filter)) {
    const d = p.tries[0].date;
    if (!m.has(d)) m.set(d, { date: d, ...emptyCount() });
    add(m.get(d), p.tries[0].res);
  }
  return [...m.values()].sort((a, b) => (a.date < b.date ? 1 : -1));
}

function order(p) {
  const { series, subject } = parseBook(p.book);
  const list = allSeries();
  return [
    list.findIndex((s) => s.id === series),
    SUBJECTS.findIndex((s) => s.id === subject),
    (bookInfo(p.book)?.units || []).findIndex((u) => u.id === p.unit),
    p.step,
    p.num,
  ];
}

/**
 * 가장 최근 결과. 보통은 마지막 회차인데, 다시 본 뒤에 단원 화면에서 답을 다시 넣었으면(처음 기록이 더 나중에 바뀌었으면) 그쪽이다.
 * 다만 이미 ○로 끝난 문제를 또 맞힌 것(★)은 ○ 그대로 본다.
 */
export function lastTry(p) {
  const last = p.tries[p.tries.length - 1];
  const first = p.tries[0];
  if (first === last || !(first.at > last.at)) return last;
  return last.res === 'O' && first.res === 'S' ? last : first;
}

/** 다시 볼 문제: 가장 최근 결과가 ○가 아닌(✕·△·★) 문제. 오래전에 틀린 문제가 위로 온다 */
export function reviewItems(idx, filter = null) {
  const out = [];
  for (const p of liveProblems(idx, filter)) {
    const last = lastTry(p);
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

/** 다시 본 문제 수와 그중 마지막에 맞힌 문제 수 */
export function reviewedStats(idx, filter = null) {
  let fixed = 0;
  let reviewed = 0;
  for (const p of liveProblems(idx, filter)) {
    if (p.tries.length > 1) {
      reviewed++;
      if (lastTry(p).res === 'O') fixed++;
    }
  }
  return { reviewed, fixed };
}

// ---------- 정답과 자동 채점 ----------

/** 답을 비교하기 좋게: 앞의 0과 소수 끝의 0을 뗀다 ('007' → '7', '0' → '0', '24.50' → '24.5') */
export function normAnswer(a) {
  const s = String(a ?? '').trim();
  return ANS_RE.test(s) ? String(Number(s)) : s;
}

/** 정답 목록 → 찾기 쉬운 모양 */
export function buildAnswers(rows = []) {
  const m = new Map();
  for (const [b, u, s, n, kind, answer] of rows) m.set(pkey(b, u, s, n), { kind, answer: normAnswer(answer) });
  return m;
}

export const answerOf = (answers, b, u, s, n) => answers.get(pkey(b, u, s, n)) || null;

/** 내 답 채점: 'O' 또는 'X'. before = 그 문제의 이전 결과: 틀렸던(✕·★) 문제를 다시 맞히면 'S'(★) */
export function grade(key, given, before = null) {
  const ok = key && normAnswer(given) === key.answer;
  if (!ok) return 'X';
  return before === 'X' || before === 'S' ? 'S' : 'O';
}

/** 정답 보여 주기: 객관식은 ③, 단답형은 숫자 그대로 */
export function showAnswer(kind, a) {
  if (a == null || a === '') return '';
  return kind === 'c' && CIRCLED[Number(a)] ? CIRCLED[Number(a)] : String(a);
}

/** 정답이 들어 있는 구분 (서버 state의 keyed) → 'book/unit/step' 집합 */
export function keyedSet(keyed = []) {
  return new Map(keyed.map(([b, u, s, n]) => [`${b}/${u}/${s}`, n]));
}

// ---------- 추가한 책 검사 (서버·화면 공용) ----------

export const NAME_MAX = 20;
export const SECTION_MAX = 12;
export const UNIT_NAME_MAX = 40;
export const UNITS_MAX = 80;

/**
 * 학생이 적은 책 정보를 검사하고 정리한다. 문제가 있으면 { error }.
 * others: 이름이 겹치면 안 되는 다른 책들
 */
export function cleanSeries(input, { others = allSeries(), newId } = {}) {
  if (!input || typeof input !== 'object') return { error: '잘못된 요청이에요.' };
  const name = String(input.name ?? '').trim().replace(/\s+/g, ' ');
  if (!name) return { error: '책 이름을 적어 주세요.' };
  if (name.length > NAME_MAX) return { error: `책 이름은 ${NAME_MAX}자 이내로 적어 주세요.` };
  const clash = others.find((s) => s.id !== input.id && norm(s.name) === norm(name));
  if (clash) return { error: `'${clash.name}' 책이 이미 있어요. 다른 이름을 적어 주세요.` };

  const subjects = SUBJECTS.map((s) => s.id).filter((id) => Array.isArray(input.subjects) && input.subjects.includes(id));
  if (!subjects.length) return { error: '과목을 하나 이상 골라 주세요.' };

  // 기록은 구분 '순서'에 붙어 있어서, 가운데 빈 칸을 걸러내면 뒤 구분의 기록이 앞으로 밀린다 → 끝의 빈 칸만 버리고 가운데 빈 칸은 오류
  const sections = (Array.isArray(input.sections) ? input.sections : [])
    .map((x) => String(x ?? '').trim().replace(/\s+/g, ' '));
  while (sections.length && !sections[sections.length - 1]) sections.pop();
  if (!sections.length) return { error: '구분을 하나 이상 적어 주세요. (예: STEP 1)' };
  if (sections.some((x) => !x)) return { error: '가운데에 비어 있는 구분 이름이 있어요. 이름을 적어 주세요. (맨 끝 구분만 뺄 수 있어요)' };
  if (sections.length > MAX_SECTIONS) return { error: `구분은 ${MAX_SECTIONS}개까지예요.` };
  if (sections.some((x) => x.length > SECTION_MAX)) return { error: `구분 이름은 ${SECTION_MAX}자 이내로 적어 주세요.` };

  // 고르지 않은 과목의 단원도 남겨 둔다 (다시 고르면 그대로 돌아오게)
  const units = {};
  for (const sub of SUBJECTS.map((x) => x.id)) {
    const list = Array.isArray(input.units?.[sub]) ? input.units[sub] : [];
    const seen = new Set();
    const out = [];
    for (const u of list) {
      const uname = String(u?.name ?? '').trim().replace(/\s+/g, ' ');
      if (!uname) continue;
      if (uname.length > UNIT_NAME_MAX) return { error: `단원 이름은 ${UNIT_NAME_MAX}자 이내로 적어 주세요: ${uname.slice(0, 12)}…` };
      let id = typeof u.id === 'string' && ID_RE.test(u.id) ? u.id : newId();
      while (seen.has(id)) id = newId();
      seen.add(id);
      out.push({ id, name: uname });
    }
    if (out.length > UNITS_MAX) return { error: `단원은 과목마다 ${UNITS_MAX}개까지예요.` };
    units[sub] = out;
  }
  // 구분마다 문제 타이머의 처음 설정 (안 보내면 저장된 걸 그대로 둔다)
  const times = Array.isArray(input.times) ? { times: cleanTimes(sections, input.times) } : {};
  return { value: { name, subjects, sections, units, ...times } };
}
