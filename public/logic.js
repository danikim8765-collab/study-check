// 공부 체크 앱의 순수 로직 (브라우저·서버 공용)

export const REWARD_FULL = 10000;   // 전부 체크
export const REWARD_PARTIAL = 5000; // 80% 이상
export const PARTIAL_PERCENT = 80;

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

// ---------- 날짜 ----------

/** 한국 시간 기준 오늘 날짜 'YYYY-MM-DD' */
export function todayKST(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}

function toUTC(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function fromUTC(dt) {
  return dt.toISOString().slice(0, 10);
}

export function addDays(dateStr, n) {
  const dt = toUTC(dateStr);
  dt.setUTCDate(dt.getUTCDate() + n);
  return fromUTC(dt);
}

export function dayDiff(a, b) {
  return Math.round((toUTC(b) - toUTC(a)) / 86400000);
}

/** '2027-01-04' -> '1월 4일 (월)' */
export function formatDate(dateStr, { weekday = true } = {}) {
  const dt = toUTC(dateStr);
  const s = `${dt.getUTCMonth() + 1}월 ${dt.getUTCDate()}일`;
  return weekday ? `${s} (${WEEKDAYS[dt.getUTCDay()]})` : s;
}

/** '2027-01-04' -> '1/4 (월)' */
export function formatShort(dateStr) {
  const dt = toUTC(dateStr);
  return `${dt.getUTCMonth() + 1}/${dt.getUTCDate()} (${WEEKDAYS[dt.getUTCDay()]})`;
}

export function formatWon(n) {
  return `${n.toLocaleString('ko-KR')}원`;
}

// ---------- 보상 계산 ----------

/** 하루 결과: 항목 수, 체크 수, 달성률, 적립금 */
export function dayResult(tasks = [], dayChecks = {}) {
  const total = tasks.length;
  const done = tasks.filter((t) => dayChecks && dayChecks[t.id]).length;
  let reward = 0;
  if (total > 0) {
    if (done === total) reward = REWARD_FULL;
    else if (done * 100 >= total * PARTIAL_PERCENT) reward = REWARD_PARTIAL;
  }
  const percent = total > 0 ? Math.floor((done * 100) / total) : 0;
  return { total, done, percent, reward };
}

/** 다음 보상까지 몇 개 더 필요한지 안내 문구 */
export function nextHint({ total, done }) {
  if (total === 0) return '';
  if (done === total) return '전부 완료! 1만 원 적립';
  const needPartial = Math.ceil((total * PARTIAL_PERCENT) / 100) - done;
  // 80%에 닿으려면 전부 해야 하는 날(할 일 4개 이하)은 5천 원 단계가 없다 → 곧바로 1만 원 안내
  if (needPartial > 0 && needPartial < total - done) return `${needPartial}개 더 체크되면 5천 원`;
  return `${total - done}개 더 체크되면 1만 원`;
}

/** 진도표 전체 요약: 오늘까지의 날짜별 결과와 누적 금액 */
export function summarize(planDays = {}, checks = {}, today = todayKST()) {
  const dates = Object.keys(planDays).sort();
  const rows = [];
  let total = 0;
  let fullDays = 0;
  let partialDays = 0;
  let upcoming = 0;
  for (const date of dates) {
    if (date > today) { upcoming++; continue; }
    const r = dayResult(planDays[date], checks[date]);
    if (r.total === 0) continue;
    rows.push({ date, ...r, isToday: date === today });
    total += r.reward;
    if (r.reward === REWARD_FULL) fullDays++;
    else if (r.reward === REWARD_PARTIAL) partialDays++;
  }
  return { rows, total, fullDays, partialDays, upcoming, firstDate: dates[0], lastDate: dates[dates.length - 1] };
}

// ---------- 엑셀 읽기 ----------

const norm = (v) => String(v ?? '').replace(/\s+/g, '').trim();
const DATE_HEADERS = ['날짜', '일자', '날자', 'date'];
const TASK_HEADERS = ['할일', '할것', '내용', '공부내용', '과제', '진도', '할일내용', 'task'];
const FAR_DAYS = 180; // 오늘과 이보다 멀면 연도를 잘못 적은 것으로 본다
const SUBJ_HEADERS = ['과목', '분류', '구분', 'subject'];

/** 날짜와 가장 가까운 연도를 고른다 (연도 없이 '1/4'만 쓴 경우) */
function nearestYear(month, day, today) {
  const y = Number(today.slice(0, 4));
  let best = null;
  for (const cand of [y - 1, y, y + 1]) {
    const s = makeDate(cand, month, day);
    if (!s) continue;
    const dist = Math.abs(dayDiff(today, s));
    if (!best || dist < best.dist) best = { s, dist };
  }
  return best && best.s;
}

function makeDate(y, m, d) {
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return fromUTC(dt);
}

/** 엑셀 셀 값(숫자 일련번호, 문자열, Date) -> 'YYYY-MM-DD' 또는 null */
export function parseDateCell(v, today = todayKST()) {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date && !isNaN(v)) {
    return makeDate(v.getFullYear(), v.getMonth() + 1, v.getDate());
  }
  if (typeof v === 'number') {
    if (v > 20000 && v < 80000) {
      // 엑셀 날짜 일련번호 (1899-12-30 기준)
      const dt = new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86400000); // 소수 부분은 시각이라 버린다 (낮 12시 이후 시각이 있어도 다음 날이 되지 않게)
      return fromUTC(dt);
    }
    return null;
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) return makeDate(+m[1], +m[2], +m[3]);
  m = s.match(/(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})/);
  if (m) return makeDate(+m[1], +m[2], +m[3]);
  m = s.match(/(\d{1,2})\s*[-./월]\s*(\d{1,2})/);
  if (m) return nearestYear(+m[1], +m[2], today);
  return null;
}

/**
 * 시트의 행 배열(첫 행들 중 하나가 제목 줄)을 진도표로 변환.
 * 반환: { days: { 'YYYY-MM-DD': [{s, t}] }, errors: [], warnings: [] }
 */
export function parsePlanRows(rows, { today = todayKST() } = {}) {
  const errors = [];
  const warnings = [];
  const days = {};

  let headerIdx = -1;
  let col = {};
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const r = (rows[i] || []).map((c) => norm(c).toLowerCase());
    const d = r.findIndex((c) => DATE_HEADERS.includes(c));
    const t = r.findIndex((c) => TASK_HEADERS.includes(c));
    if (d >= 0 && t >= 0) {
      headerIdx = i;
      col = { date: d, task: t, subj: r.findIndex((c) => SUBJ_HEADERS.includes(c)) };
      break;
    }
  }
  if (headerIdx < 0) {
    errors.push("제목 줄을 찾지 못했어요. 첫 줄에 '날짜', '과목', '할 일' 제목을 적어 주세요.");
    return { days, errors, warnings };
  }

  let lastDate = null;
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i] || [];
    const rowNo = i + 1; // 엑셀 행 번호
    const rawDate = r[col.date];
    const text = String(r[col.task] ?? '').trim();
    const subj = col.subj >= 0 ? String(r[col.subj] ?? '').trim() : '';

    if (rawDate !== undefined && rawDate !== null && String(rawDate).trim() !== '') {
      const d = parseDateCell(rawDate, today);
      if (!d) {
        // 엑셀이 '1.4'를 숫자로 저장한 칸은 1월 4일인지 1.40인지 알 수 없다 → 날짜를 어떻게 적어야 하는지 알려 준다
        const numHint = typeof rawDate === 'number' ? " 엑셀이 숫자로 저장한 칸이에요. 칸 서식을 '텍스트'로 바꾸고 적어 주세요." : '';
        errors.push(`${rowNo}행: 날짜 '${rawDate}'를 읽을 수 없어요. 2027-01-04 처럼 적어 주세요.${numHint}`);
        lastDate = null;
        continue;
      }
      lastDate = d;
    }
    if (!text) continue; // 빈 줄 (또는 할 일 없는 날)
    if (!lastDate) {
      errors.push(`${rowNo}행: '${text}'의 날짜가 없어요.`);
      continue;
    }
    (days[lastDate] ||= []).push({ s: subj.slice(0, 30), t: text.slice(0, 200) });
  }

  const dates = Object.keys(days).sort();
  if (dates.length === 0 && errors.length === 0) {
    errors.push('할 일이 하나도 없어요. 제목 줄 아래에 날짜와 할 일을 적어 주세요.');
  }
  // 올해 엑셀에 '1/4'라고만 치면 엑셀이 '올해' 연도를 붙여서, 내년 1월 계획이 지난 1월로 들어온다 → 반년 넘게 떨어진 날짜는 막고 알려 준다
  const far = dates.filter((d) => Math.abs(dayDiff(today, d)) > FAR_DAYS);
  if (far.length) {
    const show = (d) => `${d.slice(0, 4)}년 ${formatDate(d, { weekday: false })}`;
    errors.push(`연도가 잘못된 것 같아요: ${far.slice(0, 3).map(show).join(', ')}${far.length > 3 ? ` 외 ${far.length - 3}일` : ''}. 엑셀에 '1/4'처럼 적으면 올해 연도가 붙어요. 2027-01-04처럼 연도까지 적어 주세요.`);
  }
  // 겨울방학 기간(1/4~2/28) 밖의 날짜는 경고만
  const outside = dates.filter((d) => {
    const md = d.slice(5);
    return md < '01-04' || md > '02-28';
  });
  if (outside.length) {
    warnings.push(`방학 기간(1/4~2/28) 밖의 날짜가 있어요: ${outside.map(formatShort).join(', ')}`);
  }
  return { days, errors, warnings };
}

// ---------- 항목 ID / 비교 ----------

export function newId() {
  const a = new Uint8Array(6);
  globalThis.crypto.getRandomValues(a);
  return Array.from(a, (b) => (b % 36).toString(36)).join('');
}

/**
 * 새 진도표 항목에 ID를 붙인다. 같은 날짜에 과목·내용이 똑같은 기존 항목이 있으면
 * 그 ID를 그대로 써서 체크 기록이 유지되게 한다.
 */
export function assignIds(newDays, currentDays = {}) {
  const out = {};
  for (const [date, tasks] of Object.entries(newDays)) {
    const pool = [...(currentDays[date] || [])];
    out[date] = tasks.map((t) => {
      const i = pool.findIndex((p) => p.s === t.s && p.t === t.t);
      if (i >= 0) {
        const [hit] = pool.splice(i, 1);
        return { id: hit.id, s: t.s, t: t.t };
      }
      return { id: t.id || newId(), s: t.s, t: t.t };
    });
  }
  return out;
}

export function sameTasks(a = [], b = []) {
  return a.length === b.length && a.every((x, i) => x.s === b[i].s && x.t === b[i].t);
}

/** 엑셀 전체 재업로드 -> 달라진 날짜만 모은 변경안 (빠진 날짜는 빈 배열 = 삭제) */
export function changedDays(currentDays = {}, newDays = {}) {
  const out = {};
  const all = new Set([...Object.keys(currentDays), ...Object.keys(newDays)]);
  for (const d of [...all].sort()) {
    const after = newDays[d] || [];
    if (!sameTasks(currentDays[d] || [], after)) out[d] = after;
  }
  return out;
}

/**
 * 하루 치 변경 내용 비교. ID 기준으로 추가/삭제/수정/그대로를 표시.
 * 반환: [{kind: 'same'|'added'|'removed'|'changed', task, before?}]
 */
export function diffTasks(before = [], after = []) {
  const rows = [];
  const afterIds = new Set(after.map((t) => t.id));
  const beforeById = new Map(before.map((t) => [t.id, t]));
  for (const t of after) {
    const b = beforeById.get(t.id);
    if (!b) rows.push({ kind: 'added', task: t });
    else if (b.s !== t.s || b.t !== t.t) rows.push({ kind: 'changed', task: t, before: b });
    else rows.push({ kind: 'same', task: t });
  }
  for (const b of before) {
    if (!afterIds.has(b.id)) rows.push({ kind: 'removed', task: b });
  }
  return rows;
}

/** 요청을 승인했을 때의 새 진도표 */
export function applyRequest(planDays = {}, req) {
  if (req.kind === 'initial') return { ...req.days };
  const out = { ...planDays };
  for (const [d, tasks] of Object.entries(req.days || {})) {
    if (!tasks || tasks.length === 0) delete out[d];
    else out[d] = tasks;
  }
  return out;
}
