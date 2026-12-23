import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import XLSX from 'xlsx';
import * as L from '../public/logic.js';

const T = (n) => Array.from({ length: n }, (_, i) => ({ id: `t${i}`, s: '', t: `task${i}` }));
const C = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`t${i}`, 1]));

test('보상: 전부 1만, 80% 이상 5천, 미만 0', () => {
  assert.equal(L.dayResult(T(5), C(5)).reward, 10000);
  assert.equal(L.dayResult(T(5), C(4)).reward, 5000);   // 정확히 80%
  assert.equal(L.dayResult(T(5), C(3)).reward, 0);
  assert.equal(L.dayResult(T(10), C(8)).reward, 5000);
  assert.equal(L.dayResult(T(10), C(7)).reward, 0);
  assert.equal(L.dayResult(T(3), C(2)).reward, 0);      // 66%
  assert.equal(L.dayResult(T(1), C(0)).reward, 0);
  assert.equal(L.dayResult([], {}).reward, 0);          // 휴식일
  // 진도표에서 빠진 항목의 체크는 세지 않음
  assert.equal(L.dayResult(T(2), { t0: 1, t1: 1, gone: 1 }).done, 2);
});

test('다음 보상 안내', () => {
  assert.equal(L.nextHint({ total: 5, done: 2 }), '2개 더 체크되면 5천 원');
  assert.equal(L.nextHint({ total: 5, done: 4 }), '1개 더 체크되면 1만 원');
  assert.equal(L.nextHint({ total: 5, done: 5 }), '전부 완료! 1만 원 적립');
  // 할 일 4개 이하인 날은 80%에 닿으려면 전부 해야 한다 → 5천 원 단계가 없다
  assert.equal(L.nextHint({ total: 4, done: 3 }), '1개 더 체크되면 1만 원');
  assert.equal(L.nextHint({ total: 4, done: 0 }), '4개 더 체크되면 1만 원');
  assert.equal(L.nextHint({ total: 1, done: 0 }), '1개 더 체크되면 1만 원');
  assert.equal(L.dayResult(T(4), { t0: 1, t1: 1, t2: 1 }).reward, 0);
});

test('누적: 오늘까지만 계산, 미래는 제외', () => {
  const plan = { '2027-01-04': T(5), '2027-01-05': T(5), '2027-01-06': T(5) };
  const checks = { '2027-01-04': C(5), '2027-01-05': C(4), '2027-01-06': C(5) };
  const s = L.summarize(plan, checks, '2027-01-05');
  assert.equal(s.total, 15000);
  assert.equal(s.rows.length, 2);
  assert.equal(s.upcoming, 1);
});

test('한국 시간 기준 날짜', () => {
  // UTC 2027-01-04 15:30 = KST 2027-01-05 00:30
  assert.equal(L.todayKST(new Date('2027-01-04T15:30:00Z')), '2027-01-05');
  assert.equal(L.todayKST(new Date('2027-01-04T14:59:00Z')), '2027-01-04');
});

test('날짜 셀 읽기', () => {
  const today = '2026-12-01';
  assert.equal(L.parseDateCell(46391, today), '2027-01-04'); // 엑셀 일련번호
  assert.equal(L.parseDateCell('2027-01-04', today), '2027-01-04');
  assert.equal(L.parseDateCell('2027.1.4', today), '2027-01-04');
  assert.equal(L.parseDateCell('1/4', today), '2027-01-04');
  assert.equal(L.parseDateCell('1월 4일 (월)', today), '2027-01-04');
  assert.equal(L.parseDateCell('2/28', '2027-01-02'), '2027-02-28');
  assert.equal(L.parseDateCell('20270104', today), '2027-01-04');
  assert.equal(L.parseDateCell('2/30', today), null);
  assert.equal(L.parseDateCell('월요일', today), null);
});

test('행 파싱: 빈 날짜는 위 줄 날짜, 빈 할 일은 무시, 오류 보고', () => {
  const rows = [
    ['겨울방학 진도표'],
    ['날짜', '과목', '할 일'],
    ['2027-01-04', '수학', 'A'],
    ['', '영어', 'B'],
    ['', '', ''],
    ['1/5', '', 'C'],
    ['이상한날', '국어', 'D'],
    ['', '국어', 'E'],
  ];
  const r = L.parsePlanRows(rows, { today: '2026-12-01' });
  assert.deepEqual(r.days['2027-01-04'], [{ s: '수학', t: 'A' }, { s: '영어', t: 'B' }]);
  assert.deepEqual(r.days['2027-01-05'], [{ s: '', t: 'C' }]);
  assert.equal(r.errors.length, 2); // 7행 날짜 오류, 8행 날짜 없음
  assert.match(r.errors[0], /^7행/);
  assert.match(r.errors[1], /^8행/);
});

test('제목 줄이 없으면 오류', () => {
  const r = L.parsePlanRows([['a', 'b'], ['c', 'd']]);
  assert.equal(r.errors.length, 1);
});

test('양식 파일(template.xlsx)을 그대로 읽을 수 있음', () => {
  const wb = XLSX.read(readFileSync(new URL('../public/template.xlsx', import.meta.url)), { type: 'buffer' });
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: '' });
  const r = L.parsePlanRows(rows, { today: '2026-12-01' });
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(Object.keys(r.days), ['2027-01-04', '2027-01-05', '2027-01-06']);
  assert.equal(r.days['2027-01-04'].length, 3);
  // '작성 방법' 시트는 제목 줄로 잘못 인식되지 않음
  const info = XLSX.utils.sheet_to_json(wb.Sheets['작성 방법'], { header: 1, raw: true, defval: '' });
  assert.match(L.parsePlanRows(info).errors[0], /제목 줄/);
});

test('방학 기간 밖 날짜는 경고', () => {
  const r = L.parsePlanRows([['날짜', '할일'], ['2027-03-02', 'x']], { today: '2026-12-01' });
  assert.equal(r.warnings.length, 1);
});

test('ID 재사용과 변경 비교', () => {
  const cur = { '2027-01-04': [{ id: 'a', s: '수학', t: 'A' }, { id: 'b', s: '영어', t: 'B' }], '2027-01-05': [{ id: 'c', s: '', t: 'C' }] };
  const next = L.assignIds({ '2027-01-04': [{ s: '수학', t: 'A' }, { s: '영어', t: 'B2' }], '2027-01-06': [{ s: '', t: 'D' }] }, cur);
  assert.equal(next['2027-01-04'][0].id, 'a'); // 같은 항목은 ID 유지 → 체크 유지
  assert.notEqual(next['2027-01-04'][1].id, 'b');
  const ch = L.changedDays(cur, next);
  assert.deepEqual(Object.keys(ch), ['2027-01-04', '2027-01-05', '2027-01-06']);
  assert.deepEqual(ch['2027-01-05'], []); // 엑셀에서 빠진 날 = 삭제
  const d = L.diffTasks(cur['2027-01-04'], [{ id: 'a', s: '수학', t: 'A+' }, { id: 'z', s: '', t: 'N' }]);
  assert.deepEqual(d.map((x) => x.kind), ['changed', 'added', 'removed']);
});

test('요청 적용', () => {
  const plan = { '2027-01-04': T(2), '2027-01-05': T(1) };
  const after = L.applyRequest(plan, { kind: 'change', days: { '2027-01-05': [], '2027-01-07': T(3) } });
  assert.deepEqual(Object.keys(after).sort(), ['2027-01-04', '2027-01-07']);
  const init = L.applyRequest(plan, { kind: 'initial', days: { '2027-01-10': T(1) } });
  assert.deepEqual(Object.keys(init), ['2027-01-10']);
});

test('엑셀 날짜: 시각이 붙은 일련번호는 그날, 숫자로 저장된 1.4는 안내', () => {
  const serial = 46391; // 2027-01-04
  assert.equal(L.parseDateCell(serial), '2027-01-04');
  assert.equal(L.parseDateCell(serial + 0.75), '2027-01-04');   // 오후 6시가 붙어도 다음 날이 되면 안 됨
  const r = L.parsePlanRows([['날짜', '할 일'], [1.4, 'x']], { today: '2027-01-01' });
  assert.match(r.errors[0], /텍스트/);
});

test('엑셀: 올해 연도가 잘못 붙은 날짜는 막는다 (2026년 12월에 1/4만 적은 경우)', () => {
  const rows = (d) => [['날짜', '할 일'], [d, '쎈']];
  const opt = { today: '2026-12-23' };
  assert.match(L.parsePlanRows(rows(46026), opt).errors[0], /연도.*2026년 1월 4일/);
  for (const d of [46391, '1/4', '2027-01-04']) {
    const r = L.parsePlanRows(rows(d), opt);
    assert.deepEqual([r.errors, Object.keys(r.days)], [[], ['2027-01-04']]);
  }
});
