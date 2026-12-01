import test from 'node:test';
import assert from 'node:assert/strict';
import * as X from '../public/ox.js';
import { BOOKS } from '../public/books.js';

// 목차가 아직 없으니 테스트용 단원을 넣는다
BOOKS[0].units.push({ id: 'a1', name: '지수와 로그' }, { id: 'a2', name: '삼각함수' });
BOOKS[2].units.push({ id: 's1', name: '경우의 수' });

const raw = {
  steps: [['algebra', 'a1', 1, 5, 1], ['algebra', 'a1', 2, 4, 6], ['stats', 's1', 1, 3, 1]],
  marks: [
    ['algebra', 'a1', 1, 1, 0, 'O', '2027-01-04', 1],
    ['algebra', 'a1', 1, 2, 0, 'X', '2027-01-04', 1],
    ['algebra', 'a1', 1, 3, 0, 'T', '2027-01-04', 1],
    ['algebra', 'a1', 2, 6, 0, 'X', '2027-01-05', 1],
    ['algebra', 'a1', 2, 6, 1, 'O', '2027-01-12', 1], // 다시 봐서 맞힘
    ['algebra', 'a1', 2, 7, 0, 'X', '2027-01-05', 1],
    ['algebra', 'a1', 2, 7, 1, 'T', '2027-01-12', 1], // 다시 봤는데 △
    ['algebra', 'a1', 1, 99, 0, 'X', '2027-01-05', 1], // 문제 수 밖 번호 → 세지 않음
    ['stats', 's1', 1, 1, 0, 'X', '2027-01-03', 1],
  ],
};

test('수분감 할 일 알아보기', () => {
  assert.equal(X.matchBook('수학', '수분감 대수 p.30~45'), 'algebra');
  assert.equal(X.matchBook('', '수분감 미적Ⅰ 2단원'), 'calc1');
  assert.equal(X.matchBook('수분감 확통', '경우의 수'), 'stats');
  assert.equal(X.matchBook('수학', '수 분 감 확률'), 'stats');
  assert.equal(X.matchBook('수학', '수분감 STEP 2'), '');      // 책 모름
  assert.equal(X.matchBook('수학', '쎈 B단계 대수'), null);    // 수분감 아님
});

test('번호 깔기: 시작 번호부터 문제 수만큼', () => {
  assert.deepEqual(X.stepNums({ count: 4, start: 6 }), [6, 7, 8, 9]);
  assert.deepEqual(X.stepNums({ count: 0, start: 1 }), []);
});

test('단원·책 통계는 첫 결과만, 문제 수 안의 번호만 센다', () => {
  const idx = X.buildIndex(raw);
  const u = X.unitStats(idx, 'algebra', 'a1');
  assert.equal(u.total, 9);
  assert.deepEqual([u.solved, u.O, u.T, u.X], [5, 1, 1, 3]);
  assert.deepEqual([u.steps[1].solved, u.steps[2].solved], [3, 2]);
  const b = X.bookStats(idx, 'algebra');
  assert.equal(b.total, 9); // a2는 문제 수를 아직 안 적음
  assert.equal(X.accuracy(b), 20);
});

test('날짜별: 그날 처음 푼 문제', () => {
  const idx = X.buildIndex(raw);
  assert.deepEqual(X.dayStats(idx, '2027-01-04'), { solved: 3, O: 1, T: 1, X: 1 });
  assert.equal(X.dayStats(idx, '2027-01-05', 'algebra').solved, 2);
  assert.equal(X.dayStats(idx, '2027-01-12').solved, 0); // 다시 본 날은 새로 푼 문제가 아님
  assert.deepEqual(X.dateList(idx).map((d) => [d.date, d.solved]), [['2027-01-05', 2], ['2027-01-04', 3], ['2027-01-03', 1]]);
});

test('다시 볼 문제: 마지막 결과가 ✕·△, 오래된 것부터', () => {
  const idx = X.buildIndex(raw);
  const items = X.reviewItems(idx);
  assert.deepEqual(items.map((p) => `${p.book}/${p.step}/${p.num}`), ['stats/1/1', 'algebra/1/2', 'algebra/1/3', 'algebra/2/7']);
  assert.equal(X.reviewItems(idx, 'algebra').length, 3);
  assert.deepEqual(X.reviewedStats(idx), { reviewed: 2, fixed: 1 });
  assert.equal(X.nextRound(X.problem(idx, 'algebra', 'a1', 2, 7)), 2);
});

test('아직 안 보낸 변경 덮어쓰기', () => {
  let r = X.applyChanges(raw, [
    { t: 'mark', book: 'algebra', unit: 'a1', step: 1, num: 4, round: 0, res: 'X', date: '2027-01-06' },
    { t: 'mark', book: 'algebra', unit: 'a1', step: 1, num: 2, round: 0, res: 'O', date: '2027-01-04' },
    { t: 'step', book: 'algebra', unit: 'a2', step: 1, count: 10, start: 1 },
  ]);
  let idx = X.buildIndex(r);
  assert.equal(X.problem(idx, 'algebra', 'a1', 1, 4).tries[0].res, 'X');
  assert.equal(X.problem(idx, 'algebra', 'a1', 1, 2).tries[0].res, 'O');
  assert.equal(X.stepInfo(idx, 'algebra', 'a2', 1).count, 10);
  // 처음 기록을 지우면 다시 본 기록도 같이 지워짐
  r = X.applyChanges(raw, [{ t: 'mark', book: 'algebra', unit: 'a1', step: 2, num: 7, round: 0, res: null }]);
  idx = X.buildIndex(r);
  assert.equal(X.problem(idx, 'algebra', 'a1', 2, 7), null);
  assert.equal(r.marks.filter((m) => m[3] === 7).length, 0);
  // 다시 본 기록만 지우기
  r = X.applyChanges(raw, [{ t: 'mark', book: 'algebra', unit: 'a1', step: 2, num: 6, round: 1, res: null }]);
  assert.equal(X.reviewItems(X.buildIndex(r), 'algebra').length, 4);
});

test('목차에서 빠진 단원의 기록은 세지 않음', () => {
  const idx = X.buildIndex({ steps: [['algebra', 'zz', 1, 3, 1]], marks: [['algebra', 'zz', 1, 1, 0, 'X', '2027-01-04', 1]] });
  assert.equal(X.reviewItems(idx).length, 0);
  assert.equal(X.dayStats(idx, '2027-01-04').solved, 0);
});
