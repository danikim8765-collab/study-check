import test from 'node:test';
import assert from 'node:assert/strict';
import * as X from '../public/ox.js';
import { SERIES } from '../public/books.js';

// 테스트용 단원을 넣는다 (수분감 대수는 실제 목차를 따로 꺼내 두고, 아래 withRealSbg 안에서만 쓴다)
const REAL_SBG = { ...SERIES[0].units };
const TEST_SBG = { algebra: [{ id: 'a1', name: '지수와 로그' }, { id: 'a2', name: '삼각함수' }], calc1: [], stats: [{ id: 's1', name: '경우의 수' }] };
Object.assign(SERIES[0].units, TEST_SBG);
function withRealSbg(fn) {
  Object.assign(SERIES[0].units, REAL_SBG);
  try { fn(); } finally { Object.assign(SERIES[0].units, TEST_SBG); }
}
SERIES[1].units.algebra.push({ id: 'n1', name: '지수' });

const A = 'sbg-algebra';
const raw = {
  steps: [[A, 'a1', 1, 5, 1], [A, 'a1', 2, 4, 6], ['sbg-stats', 's1', 1, 3, 1], ['neuron-algebra', 'n1', 1, 3, 1]],
  marks: [
    [A, 'a1', 1, 1, 0, 'O', '2027-01-04', 1],
    [A, 'a1', 1, 2, 0, 'X', '2027-01-04', 1],
    [A, 'a1', 1, 3, 0, 'T', '2027-01-04', 1],
    [A, 'a1', 2, 6, 0, 'X', '2027-01-05', 1],
    [A, 'a1', 2, 6, 1, 'O', '2027-01-12', 1], // 다시 봐서 맞힘
    [A, 'a1', 2, 7, 0, 'X', '2027-01-05', 1],
    [A, 'a1', 2, 7, 1, 'T', '2027-01-12', 1], // 다시 봤는데 △
    [A, 'a1', 1, 99, 0, 'X', '2027-01-05', 1], // 문제 수 밖 번호 → 세지 않음
    [A, 'a1', 3, 1, 0, 'X', '2027-01-05', 1],  // 없는 구분(STEP 3) → 세지 않음
    ['sbg-stats', 's1', 1, 1, 0, 'X', '2027-01-03', 1],
    ['neuron-algebra', 'n1', 1, 1, 0, 'X', '2027-01-04', 1],
  ],
};

test('기본 책: 수분감·뉴런·시냅스는 대수·미적Ⅰ·확통, 드릴 제로 1·2는 확통만', () => {
  assert.deepEqual(X.allSeries().map((s) => s.name), ['수분감', '뉴런', '시냅스', '드릴 제로 1', '드릴 제로 2']);
  for (const s of X.allSeries().slice(0, 3)) assert.deepEqual(s.subjects, ['algebra', 'calc1', 'stats']);
  assert.deepEqual(X.seriesById('drillzero1').subjects, ['stats']);
  assert.equal(X.bookLabel('drillzero1-stats'), '드릴 제로 1 확통');
  assert.deepEqual(X.sectionsOf('drillzero1-stats'), ['문제']);
  assert.equal(X.bookInfo('drillzero1-stats').units.length, 7);
  assert.equal(X.bookInfo('drillzero1-algebra'), null);
  assert.deepEqual(X.seriesById('drillzero2').subjects, ['stats']);
  assert.equal(X.bookLabel('drillzero2-stats'), '드릴 제로 2 확통');
  assert.deepEqual(X.sectionsOf('drillzero2-stats'), ['문제']);
  assert.deepEqual(X.bookInfo('drillzero2-stats').units.map((u) => u.id), ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7']);
  assert.equal(X.bookInfo('drillzero2-algebra'), null);
  // 수분감 대수는 목차의 주제 12개가 단원 (a01~a12), 미적Ⅰ은 주제1~9 (m01~m09), 확통은 주제0~9 (s00~s09)
  withRealSbg(() => {
    assert.deepEqual(X.bookInfo('sbg-algebra').units.map((u) => u.id), Array.from({ length: 12 }, (_, i) => `a${String(i + 1).padStart(2, '0')}`));
    assert.equal(X.bookInfo('sbg-algebra').units[11].name, '주제12 수학적 귀납법');
    assert.deepEqual(X.bookInfo('sbg-calc1').units.map((u) => u.id), Array.from({ length: 9 }, (_, i) => `m${String(i + 1).padStart(2, '0')}`));
    assert.equal(X.bookInfo('sbg-calc1').units[8].name, '주제9 최고난도');
    assert.deepEqual(X.bookInfo('sbg-stats').units.map((u) => u.id), Array.from({ length: 10 }, (_, i) => `s${String(i).padStart(2, '0')}`));
    // 주제0부터 시작하니까 '주제 3'은 목차 순서(4번째)가 아니라 이름의 번호로 찾는다
    assert.equal(X.matchUnit('sbg-stats', '수분감 확통 주제 3'), 's03');
    assert.equal(X.matchUnit('sbg-stats', '수분감 확통 주제0'), 's00');
    assert.equal(X.matchUnit('sbg-stats', '수분감 확통 주제 10'), null);                       // 없는 주제 (목차 순서로 주제9를 잡으면 안 됨)
    assert.equal(X.matchUnit('sbg-calc1', '수분감 미적 주제0'), null);
    assert.equal(X.matchUnit('sbg-stats', '수분감 확통 조건부확률'), 's04');
    assert.equal(X.matchUnit('sbg-calc1', '수분감 미적 주제 4'), 'm04');
    assert.equal(X.matchUnit('sbg-algebra', '수분감 대수 주제 8'), 'a08');
  });
  assert.equal(X.bookInfo('sbg-calc1').units.length, 0);
  assert.equal(X.bookInfo('sbg-stats').units.length, 1); // (이 테스트 파일이 넣은 테스트용 단원)
  // 기본 책 단원 id는 겹치면 안 된다
  for (const s of SERIES) for (const list of Object.values(s.units)) assert.equal(new Set(list.map((u) => u.id)).size, list.length);
  assert.equal(X.bookLabel('synapse-calc1'), '시냅스 미적Ⅰ');
  assert.deepEqual(X.sectionsOf('neuron-stats'), ['STEP 1', 'STEP 2']);
  assert.equal(X.bookInfo('nope-algebra'), null);
});

test('할 일에서 책 알아보기', () => {
  assert.deepEqual(X.matchBook('수학', '수분감 대수 p.30~45'), { series: 'sbg', book: 'sbg-algebra' });
  assert.deepEqual(X.matchBook('', '뉴런 미적Ⅰ 2강'), { series: 'neuron', book: 'neuron-calc1' });
  assert.deepEqual(X.matchBook('시냅스 확통', '경우의 수'), { series: 'synapse', book: 'synapse-stats' });
  assert.deepEqual(X.matchBook('수학', '수 분 감 확률'), { series: 'sbg', book: 'sbg-stats' });
  assert.deepEqual(X.matchBook('수학', '수분감 STEP 2'), { series: 'sbg', book: null }); // 과목 모름
  assert.equal(X.matchBook('수학', '쎈 B단계 대수'), null);                              // 아직 없는 책
});

test('드릴 제로: 권 번호, 할 일에서 단원 알아보기', () => {
  const D = 'drillzero1-stats';
  assert.deepEqual(X.matchBook('수학', '드릴제로1 Ch.3'), { series: 'drillzero1', book: D });
  assert.deepEqual(X.matchBook('수학', '드릴 제로 1 3단원'), { series: 'drillzero1', book: D });
  assert.deepEqual(X.matchBook('확통', '드릴제로 챕터 2'), { series: 'drillzero1', book: D }); // 권 번호 없이
  X.setCustomSeries([{ id: 'c9', name: '마플 1', subjects: ['stats'], sections: ['A'], units: {} }]);
  assert.equal(X.matchBook('수학', '마플12'), null);                                         // 숫자로 끝나는 이름: 12권은 1권이 아님
  assert.deepEqual(X.matchBook('수학', '마플 1 p.3'), { series: 'c9', book: 'c9-stats' });
  X.setCustomSeries([]);
  assert.equal(X.matchUnit(D, '드릴제로1 Ch.3'), 'c3');
  assert.equal(X.matchUnit(D, '드릴 제로 1 Chapter 4 풀기'), 'c4');
  assert.equal(X.matchUnit(D, '드릴제로1 5단원'), 'c5');
  assert.equal(X.matchUnit(D, '드릴제로1 2~3단원'), 'c2');                                    // 범위면 앞 번호
  assert.equal(X.matchUnit(D, '드릴제로 확률의 계산'), 'c3');                                  // 단원 이름
  assert.equal(X.matchUnit(D, '드릴제로 조건부 확률'), null);                                   // 이름이 다 맞아야
  assert.equal(X.matchUnit(D, '드릴제로1 통계적 추정 복습'), 'c7');
  assert.equal(X.matchUnit(D, '드릴제로1'), null);                                           // 단원 모름 → 책 첫 화면
  assert.equal(X.matchUnit(D, '드릴제로1 Ch.9'), null);                                       // 없는 단원
});

test('드릴 제로 2: 1권과 구분, 단원 알아보기', () => {
  const D1 = 'drillzero1-stats';
  const D2 = 'drillzero2-stats';
  assert.deepEqual(X.matchBook('수학', '드릴제로2 Ch.3'), { series: 'drillzero2', book: D2 });
  assert.deepEqual(X.matchBook('수학', '드릴 제로 2 3단원'), { series: 'drillzero2', book: D2 });
  assert.deepEqual(X.matchBook('수학', '드릴제로2 3단원'), { series: 'drillzero2', book: D2 });    // 2 다음의 3은 단원 번호
  assert.deepEqual(X.matchBook('수학', '드릴제로2 5~7단원'), { series: 'drillzero2', book: D2 });
  assert.equal(X.matchUnit(D2, '드릴제로2 3단원'), 'c3');
  assert.equal(X.matchUnit(D2, '드릴제로2 5~7단원'), 'c5');
  assert.deepEqual(X.matchBook('수학', '드릴제로1 2단원'), { series: 'drillzero1', book: D1 });
  assert.deepEqual(X.matchBook('수학', '드릴제로23단원'), { series: 'drillzero1', book: D1 });   // 띄어쓰기 없이 붙으면 23권 (없는 권) → 권 번호 없는 글로 본다
  assert.deepEqual(X.matchBook('확통', '드릴제로 챕터 2'), { series: 'drillzero1', book: D1 }); // 권 번호 없으면 1권
  assert.deepEqual(X.matchBook('수학', '드릴제로1 Ch.3'), { series: 'drillzero1', book: D1 });
  assert.equal(X.matchBook('수학', '드릴제로3 Ch.1')?.series, 'drillzero1');                    // 없는 권은 권 번호 없는 글로 본다
  assert.equal(X.matchUnit(D2, '드릴제로2 Ch.6'), 'c6');
  assert.equal(X.matchUnit(D2, '드릴 제로 2 확률의 계산 풀기'), 'c3');
  assert.equal(X.matchUnit(D2, '드릴제로2'), null);
});

test('수분감 대수: 주제 번호·이름으로 단원 알아보기', () => withRealSbg(() => {
  const B = 'sbg-algebra';
  assert.deepEqual(X.matchBook('수학', '수분감 대수 주제3'), { series: 'sbg', book: B });
  assert.equal(X.matchUnit(B, '수분감 대수 주제3'), 'a03');
  assert.equal(X.matchUnit(B, '수분감 대수 주제 12 STEP 1'), 'a12');                          // 두 자리 번호
  assert.equal(X.matchUnit(B, '수분감 대수 주제1 STEP 2'), 'a01');                            // 1 ≠ 10~12
  assert.equal(X.matchUnit(B, '수분감 대수 3단원'), 'a03');
  assert.equal(X.matchUnit(B, '수분감 대수 등차수열 STEP 1'), 'a08');                         // 이름 (주제 번호는 없어도 됨)
  assert.equal(X.matchUnit(B, '수분감 대수 삼각함수의 도형 활용'), 'a07');
  assert.equal(X.matchUnit(B, '수분감 대수 주제 13'), null);                                  // 없는 주제
  assert.equal(X.matchUnit(B, '수분감 대수 STEP 1'), null);                                   // 단원 모름 → 책 첫 화면
  assert.equal(X.matchUnit('sbg-stats', '수분감 확통 주제 4 (확률의 계산 복습)'), 's04');            // 번호가 이름보다 먼저
  assert.equal(X.matchUnit('sbg-stats', '수분감 확통 주제 10 확률의 계산'), 's03');                 // 없는 번호면 이름으로
  assert.equal(X.matchUnit('drillzero1-stats', 'lunch 2 드릴제로1'), null);                          // 'lunch'의 ch는 챕터가 아님
  assert.equal(X.matchUnit('neuron-calc1', '뉴런 미적 주제1'), null);                         // 단원 목록이 없는 책
}));

test('책마다 채점 방식: 기본은 auto, 바꾼 것은 덮어쓰기', () => {
  let idx = X.buildIndex({ modes: [['drillzero1-stats', 'ox']] });
  assert.equal(X.bookMode(idx, 'drillzero1-stats'), 'ox');
  assert.equal(X.bookMode(idx, 'sbg-algebra'), 'auto');
  idx = X.buildIndex(X.applyChanges({ modes: [['drillzero1-stats', 'ox']] }, [{ t: 'mode', book: 'drillzero1-stats', mode: 'auto' }, { t: 'mode', book: 'sbg-stats', mode: 'ox' }]));
  assert.equal(X.bookMode(idx, 'drillzero1-stats'), 'auto');
  assert.equal(X.bookMode(idx, 'sbg-stats'), 'ox');
});

test('번호 깔기: 시작 번호부터 문제 수만큼', () => {
  assert.deepEqual(X.stepNums({ count: 4, start: 6 }), [6, 7, 8, 9]);
  assert.deepEqual(X.stepNums({ count: 0, start: 1 }), []);
});

test('단원·책 통계는 첫 결과만, 문제 수·구분 안의 번호만 센다', () => {
  const idx = X.buildIndex(raw);
  const u = X.unitStats(idx, A, 'a1');
  assert.equal(u.total, 9);
  assert.deepEqual([u.solved, u.O, u.T, u.X], [5, 1, 1, 3]);
  assert.deepEqual([u.steps[1].solved, u.steps[2].solved], [3, 2]);
  const b = X.bookStats(idx, A);
  assert.equal(b.total, 9); // a2는 문제 수를 아직 안 적음
  assert.deepEqual([b.solved, b.O, b.T, b.X], [5, 1, 1, 3]);
  assert.equal(X.accuracy, undefined); // 정답률은 안 씀 (△를 틀린 걸로 셀 수 없어서)
});

test('날짜별: 그날 처음 푼 문제, 책별로 거르기', () => {
  const idx = X.buildIndex(raw);
  assert.deepEqual(X.dayStats(idx, '2027-01-04'), { solved: 4, O: 1, S: 0, T: 1, X: 2 });
  assert.equal(X.dayStats(idx, '2027-01-04', { series: 'sbg' }).solved, 3);
  assert.equal(X.dayStats(idx, '2027-01-04', { book: 'neuron-algebra' }).solved, 1);
  assert.equal(X.dayStats(idx, '2027-01-12').solved, 0); // 다시 본 날은 새로 푼 문제가 아님
  assert.deepEqual(X.dateList(idx, { series: 'sbg' }).map((d) => [d.date, d.solved]), [['2027-01-05', 2], ['2027-01-04', 3], ['2027-01-03', 1]]);
});

test('다시 볼 문제: 마지막 결과가 ✕·△, 오래된 것부터', () => {
  const idx = X.buildIndex(raw);
  const items = X.reviewItems(idx);
  assert.deepEqual(items.map((p) => `${p.book}/${p.step}/${p.num}`),
    ['sbg-stats/1/1', 'sbg-algebra/1/2', 'sbg-algebra/1/3', 'neuron-algebra/1/1', 'sbg-algebra/2/7']);
  assert.equal(X.reviewItems(idx, { book: A }).length, 3);
  assert.equal(X.reviewItems(idx, { series: 'neuron' }).length, 1);
  assert.deepEqual(X.reviewedStats(idx), { reviewed: 2, fixed: 1 });
  assert.equal(X.nextRound(X.problem(idx, A, 'a1', 2, 7)), 2);
});

test('아직 안 보낸 변경 덮어쓰기', () => {
  let r = X.applyChanges(raw, [
    { t: 'mark', book: A, unit: 'a1', step: 1, num: 4, round: 0, res: 'X', date: '2027-01-06' },
    { t: 'mark', book: A, unit: 'a1', step: 1, num: 2, round: 0, res: 'O', date: '2027-01-04' },
    { t: 'step', book: A, unit: 'a2', step: 1, count: 10, start: 1 },
  ]);
  let idx = X.buildIndex(r);
  assert.equal(X.problem(idx, A, 'a1', 1, 4).tries[0].res, 'X');
  assert.equal(X.problem(idx, A, 'a1', 1, 2).tries[0].res, 'O');
  assert.equal(X.stepInfo(idx, A, 'a2', 1).count, 10);
  r = X.applyChanges(raw, [{ t: 'mark', book: A, unit: 'a1', step: 2, num: 7, round: 0, res: null }]);
  idx = X.buildIndex(r);
  assert.equal(X.problem(idx, A, 'a1', 2, 7), null); // 다시 본 기록도 같이 지워짐
  assert.equal(r.marks.filter((m) => m[3] === 7).length, 0);
  r = X.applyChanges(raw, [{ t: 'mark', book: A, unit: 'a1', step: 2, num: 6, round: 1, res: null }]);
  assert.equal(X.reviewItems(X.buildIndex(r), { book: A }).length, 4);
});

test('목차에서 빠진 단원의 기록은 세지 않음', () => {
  const idx = X.buildIndex({ steps: [[A, 'zz', 1, 3, 1]], marks: [[A, 'zz', 1, 1, 0, 'X', '2027-01-04', 1]] });
  assert.equal(X.reviewItems(idx).length, 0);
  assert.equal(X.dayStats(idx, '2027-01-04').solved, 0);
});

test('추가한 책: 과목·구분·단원, 할 일 연결', () => {
  X.setCustomSeries([
    { id: 'c1', name: '쎈', subjects: ['algebra', 'calc1'], sections: ['A', 'B', 'C'], units: { algebra: [{ id: 'u1', name: '다항식' }], calc1: [], stats: [{ id: 'u9', name: '옛 단원' }] } },
    { id: 'c2', name: '마플 확통', subjects: ['stats'], sections: ['문제'], units: { stats: [{ id: 'u1', name: '순열' }] } },
    { id: 'c3', name: '수분감 확통 N제', subjects: ['stats'], sections: ['문제'], units: {} },
  ]);
  assert.deepEqual(X.allSeries().map((s) => s.name), ['수분감', '뉴런', '시냅스', '드릴 제로 1', '드릴 제로 2', '쎈', '마플 확통', '수분감 확통 N제']);
  assert.deepEqual(X.sectionsOf('c1-algebra'), ['A', 'B', 'C']);
  assert.equal(X.bookInfo('c1-stats'), null); // 고르지 않은 과목
  assert.deepEqual(X.matchBook('수학', '쎈 대수 B단계 p.30'), { series: 'c1', book: 'c1-algebra' });
  assert.deepEqual(X.matchBook('수학', '쎈 p.30'), { series: 'c1', book: null });
  assert.deepEqual(X.matchBook('수학', '마플확통 순열'), { series: 'c2', book: 'c2-stats' }); // 과목 하나면 바로 그 책
  assert.deepEqual(X.matchBook('', '수분감 확통 N제 3회'), { series: 'c3', book: 'c3-stats' }); // 긴 이름 먼저
  const idx = X.buildIndex({ steps: [['c1-algebra', 'u1', 3, 2, 1]], marks: [['c1-algebra', 'u1', 3, 1, 0, 'X', '2027-01-04', 1]] });
  assert.equal(X.unitStats(idx, 'c1-algebra', 'u1').steps[3].X, 1); // C 구분
  assert.equal(X.reviewItems(idx, { series: 'c1' }).length, 1);
  X.setCustomSeries([]);
});

test('추가한 책 검사', () => {
  let n = 0;
  const newId = () => `g${n++}`;
  const ok = X.cleanSeries({ name: '  쎈  ', subjects: ['calc1', 'algebra', 'zz'], sections: ['A', ' B ', ''], units: { algebra: [{ name: '다항식' }, { id: 'keep', name: ' 방정식 ' }, { name: ' ' }] } }, { newId });
  assert.deepEqual(ok.value, {
    name: '쎈', subjects: ['algebra', 'calc1'], sections: ['A', 'B'],
    units: { algebra: [{ id: 'g0', name: '다항식' }, { id: 'keep', name: '방정식' }], calc1: [], stats: [] },
  });
  const err = (input) => X.cleanSeries({ name: '쎈', subjects: ['algebra'], sections: ['A'], ...input }, { newId }).error;
  assert.match(err({ name: '' }), /이름/);
  assert.match(err({ name: '수 분감' }), /이미 있어요/);   // 기본 책과 겹침
  assert.match(err({ subjects: [] }), /과목/);
  assert.match(err({ sections: [] }), /구분/);
  assert.match(err({ sections: ['1', '2', '3', '4', '5', '6', '7'] }), /6개/);
  assert.match(err({ name: 'x'.repeat(21) }), /20자/);
  // 가운데 빈 구분을 걸러내면 뒤 구분의 기록이 앞으로 밀리므로 오류. 끝의 빈 칸만 버린다
  assert.match(err({ sections: ['A', '', 'C'] }), /비어 있는 구분/);
  assert.deepEqual(X.cleanSeries({ name: '쎈', subjects: ['algebra'], sections: ['A', 'B', ' ', ''] }, { newId }).value.sections, ['A', 'B']);
});

test('문제 타이머 처음 설정: 책·구분마다 [한 문제, 더 하기, 답 몇 개씩], 추가한 책은 적은 대로', () => {
  assert.deepEqual(['sbg-algebra', 'neuron-calc1', 'synapse-stats'].map((b) => [X.timeOf(b, 1), X.timeOf(b, 2)]), Array(3).fill([[5, 3, 1], [10, 5, 5]]));
  assert.deepEqual([X.timeOf('drillzero1-stats', 1), X.timeOf('drillzero2-stats', 1)], [[10, 5, 5], [10, 5, 5]]);
  const book = { name: '쎈', subjects: ['algebra'], sections: ['A', 'B', 'C', ''] };
  const { value } = X.cleanSeries({ ...book, times: [[3, 3, 5], [99, 'x', 2]] }, { newId: () => 'g' });
  assert.deepEqual(value.times, [[3, 3, 5], [10, 5, 5], [10, 5, 5]]); // 이상한 값·안 적은 구분은 처음 설정
  assert.equal('times' in X.cleanSeries(book, { newId: () => 'g' }).value, false);
  X.setCustomSeries([{ id: 'c1', ...value }, { id: 'c2', ...value, name: '옛 책', times: undefined }, { id: 'c3', ...value, name: '한 구분', sections: ['문제'], times: undefined }]);
  assert.deepEqual([X.timeOf('c1-algebra', 1), X.timeOf('c1-algebra', 2)], [[3, 3, 5], [10, 5, 5]]);
  assert.deepEqual([X.timeOf('c2-algebra', 1), X.timeOf('c2-algebra', 2), X.timeOf('c3-algebra', 1)], [[10, 5, 1], [10, 5, 5], [10, 5, 5]]);
  X.setCustomSeries([]);
});

test('표시 4가지: ○ 맞음, ★ 다시 풀어 맞힘, △ 반만, ✕ 틀림', () => {
  assert.deepEqual(X.RESULTS, ['O', 'S', 'T', 'X']);
  assert.equal(X.MARK.S, '★');
  const key = { kind: 'n', answer: '12' };
  assert.equal(X.grade(key, '12'), 'O');
  assert.equal(X.grade(key, '12', 'X'), 'S');   // 틀렸던 문제를 다시 맞힘 → ★
  assert.equal(X.grade(key, '12', 'S'), 'S');
  assert.equal(X.grade(key, '12', 'T'), 'O');
  assert.equal(X.grade(key, '7', 'S'), 'X');
  const idx = X.buildIndex({
    steps: [['sbg-algebra', 'a1', 1, 4, 1]],
    marks: [
      ['sbg-algebra', 'a1', 1, 1, 0, 'O', '2027-01-04', 1], ['sbg-algebra', 'a1', 1, 2, 0, 'S', '2027-01-04', 1],
      ['sbg-algebra', 'a1', 1, 3, 0, 'T', '2027-01-04', 1], ['sbg-algebra', 'a1', 1, 4, 0, 'X', '2027-01-04', 1],
    ],
  });
  const u = X.unitStats(idx, 'sbg-algebra', 'a1');
  assert.deepEqual([u.solved, u.O, u.S, u.T, u.X], [4, 1, 1, 1, 1]);
  assert.deepEqual(X.reviewItems(idx, { book: 'sbg-algebra' }).map((p) => p.num).sort(), [2, 3, 4]); // ★도 다시 볼 문제
  assert.equal(X.dayStats(idx, '2027-01-04').S, 1);
});

test('정답 자동 채점', () => {
  assert.equal(X.normAnswer('007'), '7');
  assert.equal(X.normAnswer('0'), '0');
  const ans = X.buildAnswers([[A, 'a1', 1, 1, 'c', '3'], [A, 'a1', 1, 2, 'n', '012']]);
  const k1 = X.answerOf(ans, A, 'a1', 1, 1);
  const k2 = X.answerOf(ans, A, 'a1', 1, 2);
  assert.equal(X.grade(k1, '3'), 'O');
  assert.equal(X.grade(k1, '4'), 'X');
  assert.equal(X.grade(k2, '12'), 'O');      // 앞의 0은 상관없음
  assert.equal(X.grade(null, '12'), 'X');
  assert.equal(X.showAnswer('c', '3'), '③');
  assert.equal(X.showAnswer('n', '120'), '120');
  assert.equal(X.answerOf(ans, A, 'a1', 1, 3), null);
  // 기록에 내 답이 같이 남는다
  const idx = X.buildIndex(X.applyChanges({ marks: [] }, [{ t: 'mark', book: A, unit: 'a1', step: 1, num: 1, round: 0, res: 'X', date: '2027-01-04', ans: '4' }]));
  assert.equal(X.problem(idx, A, 'a1', 1, 1).tries[0].ans, '4');
  assert.deepEqual([...X.keyedSet([[A, 'a1', 1, 30]])], [[`${A}/a1/1`, 30]]);
});

test('소수 정답: 24.75 같은 답도 채점된다 (소수점 아래 두 자리까지)', async () => {
  for (const ok of ['0', '7', '1234', '0.5', '24.75', '24.5', '007', '12.30']) assert.ok(X.ANS_RE.test(ok), ok);
  for (const bad of ['', '.5', '24.', '24.755', '12345', '1.2.3', '-3', '3/4', '24,75', '1e3']) assert.ok(!X.ANS_RE.test(bad), bad);
  assert.equal(X.normAnswer('24.75'), '24.75');
  assert.equal(X.normAnswer('24.50'), '24.5');                                                // 끝의 0은 상관없음
  assert.equal(X.normAnswer('012.5'), '12.5');
  const ans = X.buildAnswers([[A, 'a1', 1, 1, 'n', '24.75']]);
  const key = X.answerOf(ans, A, 'a1', 1, 1);
  assert.equal(X.grade(key, '24.75'), 'O');
  assert.equal(X.grade(key, '24.7'), 'X');
  assert.equal(X.grade(key, '2475'), 'X');                                                    // 소수점을 빼먹으면 틀림
  assert.equal(X.grade(key, '24.75', 'X'), 'S');                                              // 틀렸다가 다시 맞히면 ★
  assert.equal(X.showAnswer('n', key.answer), '24.75');
  const { parseAnswer, toSql } = await import('../tools/answers.mjs');
  assert.deepEqual(parseAnswer('24.75'), { kind: 'n', answer: '24.75' });
  assert.deepEqual(parseAnswer('24.50'), { kind: 'n', answer: '24.5' });
  assert.throws(() => parseAnswer('24.755'), /읽을 수 없어요/);
  assert.throws(() => parseAnswer('24, 75'), /읽을 수 없어요/);
  const { sql } = toSql({ book: A, units: { a1: { 1: { answers: '⑤ 24.75 ②' } } } }, 1);
  assert.match(sql, /VALUES \('sbg-algebra', 'a1', 1, 2, 'n', '24.75', 1\)/);
  assert.match(sql, /UPDATE ox_marks SET result = CASE WHEN ans = '24.75'/);
});

test('정답 넣는 도구: 객관식·단답형 읽기, SQL 만들기', async () => {
  const { parseAnswer, toSql } = await import('../tools/answers.mjs');
  assert.deepEqual(parseAnswer('③'), { kind: 'c', answer: '3' });
  assert.deepEqual(parseAnswer('012'), { kind: 'n', answer: '12' });
  assert.throws(() => parseAnswer('3/4'), /읽을 수 없어요/);
  const { sql, total } = toSql({ book: A, units: { a1: { 1: { start: 5, answers: '③ 12, ⑤' } } } }, 1);
  assert.equal(total, 3);
  assert.match(sql, /VALUES \('sbg-algebra', 'a1', 1, 5, 'c', '3', 1\)/);
  assert.match(sql, /VALUES \('sbg-algebra', 'a1', 1, 7, 'c', '5', 1\)/);
  assert.match(sql, /ox_steps .* VALUES \('sbg-algebra', 'a1', 1, 3, 5, 1\)/);
  assert.match(sql, /UPDATE ox_marks SET result = CASE WHEN ans = '12'/);
  assert.throws(() => toSql({ book: 'x', units: {} }), /책 id/);
});

test('정답 넣는 도구: "-"는 번호 자리만 두고 정답은 비운다', async () => {
  const { parseAnswer, toSql, NO_ANSWER } = await import('../tools/answers.mjs');
  assert.equal(NO_ANSWER, '-');
  assert.equal(parseAnswer('-'), null);
  const { sql, total } = toSql({ book: A, units: { a1: { 1: { start: 1, answers: '④ - ① 36' } } } }, 1);
  assert.equal(total, 3);                                                                     // 정답이 들어간 문제 수
  assert.match(sql, /VALUES \('sbg-algebra', 'a1', 1, 1, 'c', '4', 1\)/);
  assert.doesNotMatch(sql, /VALUES \('sbg-algebra', 'a1', 1, 2,/);                            // 2번은 정답 없음
  assert.match(sql, /VALUES \('sbg-algebra', 'a1', 1, 3, 'c', '1', 1\)/);                    // 3번은 그대로 3번
  assert.match(sql, /VALUES \('sbg-algebra', 'a1', 1, 4, 'n', '36', 1\)/);
  assert.match(sql, /ox_steps .* VALUES \('sbg-algebra', 'a1', 1, 4, 1, 1\)/);               // 문제 수는 빈 자리까지 4
  assert.match(sql, /DELETE FROM ox_answers WHERE book = 'sbg-algebra' AND unit = 'a1' AND step = 1;/); // 예전 정답은 지움
  assert.throws(() => toSql({ book: A, units: { a1: { 1: { answers: '- -' } } } }), /정답이 하나도 없어요/);
  assert.throws(() => toSql({ book: A, units: { a1: { 1: { answers: ['12, 34'] } } } }), /읽을 수 없어요/); // 한 칸에 두 정답은 거부
});

test('문제별 코멘트: 쌓이고, 지우면 빠지고, 문제마다 따로', () => {
  const raw = { notes: [['n1aaaa', 'sbg-algebra', 'a1', 1, 3, '첫 메모', '2027-01-05', 10]] };
  const next = X.applyChanges(raw, [
    { t: 'note', id: 'n2bbbb', book: 'sbg-algebra', unit: 'a1', step: 1, num: 3, text: '두 번째', date: '2027-01-06', at: 20 },
    { t: 'note', id: 'n3cccc', book: 'sbg-algebra', unit: 'a1', step: 1, num: 4, text: '다른 문제', date: '2027-01-06', at: 30 },
  ]);
  const idx = X.buildIndex(next);
  assert.deepEqual(X.notesOf(idx, 'sbg-algebra', 'a1', 1, 3).map((n) => n.text), ['첫 메모', '두 번째']);
  assert.equal(X.notesOf(idx, 'sbg-algebra', 'a1', 1, 4).length, 1);
  assert.deepEqual(X.notesOf(idx, 'sbg-algebra', 'a1', 1, 5), []);
  const del = X.buildIndex(X.applyChanges(next, [{ t: 'note', id: 'n1aaaa', text: null }]));
  assert.deepEqual(X.notesOf(del, 'sbg-algebra', 'a1', 1, 3).map((n) => n.text), ['두 번째']);
  assert.equal(X.cleanNote('  부호 실수\r\n\n\n\n다시  '), '부호 실수\n\n다시');
  assert.equal(X.cleanNote(null), '');
});

test('다시 볼 문제: 다시 본 뒤 단원에서 또 틀리면 다시 올라오고, ○로 끝난 걸 또 맞히면 안 올라온다', () => {
  const list = (r0, at0, r1, at1) => X.reviewItems(X.buildIndex({ steps: [[A, 'a1', 1, 5, 1]], marks: [[A, 'a1', 1, 1, 0, r0, '2027-01-04', at0], [A, 'a1', 1, 1, 1, r1, '2027-01-05', at1]] })).map((p) => p.last.res);
  assert.deepEqual(list('X', 20, 'O', 10), ['X']);
  assert.deepEqual(list('S', 20, 'O', 10), []);
  assert.deepEqual(list('S', 20, 'X', 10), ['S']);
  assert.deepEqual(list('X', 10, 'O', 20), []);
});

test('할 일의 "2장 풀기"는 종이 장수라 단원으로 보지 않는다, 3장·Ch.3·2~3단원은 단원', () => withRealSbg(() => {
  for (const t of ['수분감 대수 2장 풀기', '수분감 대수 3장씩']) assert.equal(X.matchUnit(A, t), null);
  for (const [t, u] of [['수분감 대수 3장', 'a03'], ['수분감 대수 Ch.3', 'a03'], ['ch 3', 'a03'], ['2~3단원', 'a02'], ['lunch 2', null]]) assert.equal(X.matchUnit(A, t), u, t);
}));

test('앱 코드에 iOS 16.3 이하에서 못 여는 정규식(뒤돌아보기)이 없다', async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const dir = new URL('../public/', import.meta.url);
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.js'))) {
    const code = readFileSync(new URL(f, dir), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    assert.ok(!/\(\?<[=!]/.test(code), f);
  }
});

test('정답 파일: 빈칸·천 단위 쉼표는 번호가 밀리니까 거부', async () => {
  const { toSql } = await import('../tools/answers.mjs');
  const sql = (answers) => toSql({ book: A, units: { a1: { 1: { answers } } } }, 1);
  assert.throws(() => sql(['③', '', '12']), /빈칸/);
  assert.throws(() => sql('③ 1,234 ①'), /쉼표/);
  assert.equal(sql('③,12,①').total, 3);
});

test('정답 고치기: 자동 채점만 다시 채점하고, 손으로 바꾼 표시는 그대로', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const { toSql } = await import('../tools/answers.mjs');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  const load = (answers) => db.exec(toSql({ book: A, units: { a1: { 1: { answers } } } }, 1).sql);
  load('③ ③ ③ ③');
  const add = (n, r, a) => db.prepare("INSERT INTO ox_marks VALUES (?, 'a1', 1, ?, 0, ?, '2027-01-05', 1, ?)").run(A, n, r, a);
  add(1, 'O', '4'); add(2, 'X', '2'); add(3, 'O', '3'); add(4, 'T', '2');
  load('③ ② ② ②');
  assert.deepEqual(db.prepare('SELECT result FROM ox_marks ORDER BY num').all().map((r) => r.result), ['O', 'O', 'X', 'T']);
});
