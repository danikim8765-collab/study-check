// 책 정답을 데이터베이스(D1)에 넣는 도구 (개발자용)
//
// 저장소가 공개라서 정답 파일은 git에 올리지 않는다 (answers/ 폴더는 .gitignore).
//
// 정답 파일 (JSON):
//   {
//     "book": "sbg-algebra",                     책id-과목id
//     "units": {
//       "a01": {                                 단원 id (public/books.js)
//         "1": { "start": 1, "answers": "③ ⑤ 12 ① 7" },   구분 1 (STEP 1). 띄어쓰기로 나눔
//         "2": { "start": 1, "answers": ["④", "120"] }    배열도 됨
//       }
//     }
//   }
//   ①~⑤ = 객관식, 숫자 = 단답형 (정수 네 자리까지, 24.75처럼 소수점 아래 두 자리까지도 됨). 번호는 start부터 차례로 붙는다.
//   - = 정답을 넣을 수 없는 문제 (정답이 두 개 이상이라 앱의 숫자 하나 채점에 안 맞는 경우 등).
//       번호 자리는 그대로 두고 정답만 비운다. 그 문제는 앱에서 '표시 찍기'로 기록한다.
//
// 쓰는 법:
//   node tools/answers.mjs answers/sbg-algebra.json [더 많은 파일…] > /tmp/answers.sql
//   node tools/answers.mjs --apply remote answers/sbg-algebra.json     실제 DB에 넣기
//   node tools/answers.mjs --apply local --persist-to DIR answers/x.json 로컬 DB에 넣기 (테스트)
//
// 넣을 때 하는 일: 그 구분의 정답을 새로 바꾸고, 문제 수·시작 번호를 정답에 맞추고,
// 이미 내 답을 넣어 자동 채점한 기록(○/✕)은 새 정답으로 다시 채점한다 (△와, 채점 뒤에 손으로 바꾼 표시는 그대로).

import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { BOOK_ID_RE, ID_RE, MAX_SECTIONS, MAX_COUNT, ANS_RE, normAnswer } from '../public/ox.js';

const CIRCLED = { '①': '1', '②': '2', '③': '3', '④': '4', '⑤': '5' };
const q = (v) => (typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);

/** 정답 없이 번호 자리만 두는 표시 */
export const NO_ANSWER = '-';

/** 정답 한 칸 읽기. NO_ANSWER('-')면 null */
export function parseAnswer(tok) {
  const t = String(tok).trim();
  if (t === NO_ANSWER) return null;
  if (CIRCLED[t]) return { kind: 'c', answer: CIRCLED[t] };
  if (ANS_RE.test(t)) return { kind: 'n', answer: normAnswer(t) };
  throw new Error(`정답을 읽을 수 없어요: '${t}' (객관식은 ①~⑤, 단답형은 숫자. 소수는 소수점 아래 두 자리까지)`);
}

export function toSql(file, now = Date.now()) {
  const { book, units } = file;
  if (!BOOK_ID_RE.test(book || '')) throw new Error(`책 id가 잘못됐어요: ${book}`);
  const out = [];
  let total = 0;
  for (const [unit, steps] of Object.entries(units || {})) {
    if (!ID_RE.test(unit)) throw new Error(`단원 id가 잘못됐어요: ${unit}`);
    for (const [stepStr, def] of Object.entries(steps)) {
      const step = Number(stepStr);
      if (!Number.isInteger(step) || step < 1 || step > MAX_SECTIONS) throw new Error(`${unit}: 구분 번호가 잘못됐어요: ${stepStr}`);
      const start = def.start ?? 1;
      // 빈칸을 그냥 버리거나 '1,234'를 둘로 나누면 그 뒤 번호가 모두 밀려서 틀리게 채점된다 → 멈추고 알려 준다
      if (Array.isArray(def.answers) && def.answers.some((x) => !String(x ?? '').trim())) throw new Error(`${unit} 구분 ${step}: 정답에 빈칸이 있어요. 정답이 없는 번호는 '-'로 적어 주세요`);
      if (!Array.isArray(def.answers) && /\d,\d{3}(?!\d)/.test(String(def.answers || ''))) throw new Error(`${unit} 구분 ${step}: '1,234'처럼 쉼표가 붙은 숫자가 있어요. 천 단위 쉼표는 빼고, 정답 사이는 띄어쓰기로 나눠 주세요`);
      const list = (Array.isArray(def.answers) ? def.answers : String(def.answers || '').split(/[\s,]+/)).filter((x) => String(x).trim());
      if (!list.length || list.length > MAX_COUNT) throw new Error(`${unit} 구분 ${step}: 정답 수가 잘못됐어요 (${list.length})`);
      const parsed = list.map(parseAnswer);
      if (!parsed.some(Boolean)) throw new Error(`${unit} 구분 ${step}: 정답이 하나도 없어요`);
      const where = `book = ${q(book)} AND unit = ${q(unit)} AND step = ${step}`;
      // 자동 채점한 기록만 다시 채점 (★는 맞으면 ★ 그대로, △는 손대지 않음).
      // 옛 정답으로 채점한 결과와 지금 표시가 다르면 손으로 바꾼 것이라 그대로 둔다 → 옛 정답을 지우기 전에 해야 한다
      parsed.forEach((a, i) => {
        if (!a) return;
        const num = start + i;
        out.push(`UPDATE ox_marks SET result = CASE WHEN ans = ${q(a.answer)} THEN (CASE WHEN result = 'S' THEN 'S' ELSE 'O' END) ELSE 'X' END WHERE ${where} AND num = ${num} AND round = 0 AND ans IS NOT NULL AND result IN ('O', 'S', 'X')`
          + ` AND NOT EXISTS (SELECT 1 FROM ox_answers k WHERE k.book = ${q(book)} AND k.unit = ${q(unit)} AND k.step = ${step} AND k.num = ${num} AND (k.answer = ox_marks.ans) <> (ox_marks.result <> 'X'));`);
      });
      out.push(`DELETE FROM ox_answers WHERE ${where};`);
      parsed.forEach((a, i) => {
        if (!a) return; // 정답 없는 번호: 번호 자리만 둔다
        const num = start + i;
        out.push(`INSERT INTO ox_answers (book, unit, step, num, kind, answer, updated_at) VALUES (${q(book)}, ${q(unit)}, ${step}, ${num}, ${q(a.kind)}, ${q(a.answer)}, ${now});`);
      });
      out.push(`INSERT INTO ox_steps (book, unit, step, count, start, updated_at) VALUES (${q(book)}, ${q(unit)}, ${step}, ${parsed.length}, ${start}, ${now}) ON CONFLICT(book, unit, step) DO UPDATE SET count = excluded.count, start = excluded.start, updated_at = excluded.updated_at;`);
      total += parsed.filter(Boolean).length;
    }
  }
  return { sql: out.join('\n'), total };
}

const HEADER = `CREATE TABLE IF NOT EXISTS ox_answers (book TEXT NOT NULL, unit TEXT NOT NULL, step INTEGER NOT NULL,
  num INTEGER NOT NULL, kind TEXT NOT NULL, answer TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (book, unit, step, num));`;

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  let apply = null;
  let persist = null;
  const files = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--apply') apply = args[++i];
    else if (args[i] === '--persist-to') persist = args[++i];
    else files.push(args[i]);
  }
  if (!files.length) { console.error('정답 파일을 주세요. 예) node tools/answers.mjs answers/sbg-algebra.json'); process.exit(1); }
  const now = Date.now();
  const parts = [HEADER];
  for (const f of files) {
    const { sql, total } = toSql(JSON.parse(readFileSync(f, 'utf8')), now);
    parts.push(sql);
    console.error(`${f}: 정답 ${total}개`);
  }
  const sql = parts.join('\n');
  if (!apply) { process.stdout.write(`${sql}\n`); process.exit(0); }
  if (!['local', 'remote'].includes(apply)) { console.error('--apply 는 local 또는 remote'); process.exit(1); }
  const tmp = path.join(mkdtempSync(path.join(os.tmpdir(), 'answers-')), 'answers.sql');
  writeFileSync(tmp, sql);
  const root = path.resolve(new URL('..', import.meta.url).pathname);
  const wargs = ['d1', 'execute', 'study-check', `--${apply}`, '--file', tmp, '-y'];
  if (persist) wargs.push('--persist-to', persist);
  execFileSync(path.join(root, 'node_modules/.bin/wrangler'), wargs, { cwd: root, stdio: 'inherit', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
}
