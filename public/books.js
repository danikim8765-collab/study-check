// 오답 기록에 쓰는 책 목록 (브라우저·서버 공용)
//
// 책(시리즈) 하나는 과목별로 한 권씩 나뉜다: 예) 수분감 → 수분감 대수, 수분감 미적분Ⅰ, 수분감 확률과 통계.
// 기본 책은 여기에 적고, 학생이 앱에서 추가한 책은 데이터베이스(ox_books)에 들어간다.
//
// 단원은 목차 사진을 받으면 units에 과목별로 채운다. 단원마다 { id, name } 하나씩.
//   id:   한 번 정하면 바꾸지 않는다 (기록이 이 id에 붙어 있다). 영어 소문자·숫자·- 로 20자 이내.
//   name: 화면에 보이는 단원 이름. 나중에 고쳐도 기록은 그대로다.
// 예) units: { algebra: [{ id: 'a01', name: '지수와 로그' }], calc1: [], stats: [] }
//
// sections: 단원 안의 문제 구분 (수분감은 STEP 1·2). 뉴런·시냅스는 목차를 받으면 실제 구성에 맞춘다.
// match: 진도표 할 일에 이 낱말이 있으면 이 책으로 본다. (띄어쓰기는 무시. 숫자로 끝나는 낱말은 뒤에 숫자가 더 붙으면 안 맞는다)
// times: 구분마다 문제 타이머의 처음 설정 [한 문제(분), 더 하기(분), 몇 문제마다 답을 넣나]. 학생이 바꾼 건 그 기기에 따로 남는다.

export const SUBJECTS = [
  { id: 'algebra', name: '대수', short: '대수', match: ['대수'] },
  { id: 'calc1', name: '미적분Ⅰ', short: '미적Ⅰ', match: ['미적', '미분', '적분'] },
  { id: 'stats', name: '확률과 통계', short: '확통', match: ['확통', '확률', '통계'] },
];

export const DEFAULT_SECTIONS = ['STEP 1', 'STEP 2'];
const STEP_TIMES = [[5, 3, 1], [10, 5, 5]];
export const MAX_SECTIONS = 6;

const ALL = ['algebra', 'calc1', 'stats'];

// 수분감 대수: 목차의 '주제' 하나가 단원 하나 (주제 번호 = 목차 순서). STEP 1·2 정답표가 주제마다 있다.
// 주제12(수학적 귀납법)는 STEP 1에만 있다.
const SBG_ALGEBRA = [
  { id: 'a01', name: '주제1 거듭제곱근' },
  { id: 'a02', name: '주제2 지수와 로그의 계산 그리고 밑의 변환' },
  { id: 'a03', name: '주제3 지수함수, 로그함수와 해석 기하' },
  { id: 'a04', name: '주제4 지수함수, 로그함수의 기하적 관계 해석' },
  { id: 'a05', name: '주제5 지수와 로그의 방정식과 부등식' },
  { id: 'a06', name: '주제6 삼각함수의 정의와 그래프' },
  { id: 'a07', name: '주제7 삼각함수의 도형 활용' },
  { id: 'a08', name: '주제8 등차수열' },
  { id: 'a09', name: '주제9 등비수열' },
  { id: 'a10', name: '주제10 여러 가지 수열의 합' },
  { id: 'a11', name: '주제11 수열의 귀납적 정의' },
  { id: 'a12', name: '주제12 수학적 귀납법' },
];

// 수분감 미적분Ⅰ: 대수처럼 목차의 '주제' 하나가 단원 하나. 주제9(최고난도)는 STEP 2에만 있다.
const SBG_CALC1 = [
  { id: 'm01', name: '주제1 함수의 극한과 부정형의 계산' },
  { id: 'm02', name: '주제2 여러 가지 함수의 연속' },
  { id: 'm03', name: '주제3 미분계수와 도함수, 접선의 방정식' },
  { id: 'm04', name: '주제4 다항함수의 해석' },
  { id: 'm05', name: '주제5 여러 가지 함수의 미분가능' },
  { id: 'm06', name: '주제6 정적분과 넓이' },
  { id: 'm07', name: '주제7 부정적분은 함수다' },
  { id: 'm08', name: '주제8 속도와 가속도 그리고 거리' },
  { id: 'm09', name: '주제9 최고난도' },
];

// 수분감 확률과 통계: 주제0(순열과 조합)부터 주제9까지. STEP 1·2 모두 주제마다 정답표가 있다.
const SBG_STATS = [
  { id: 's00', name: '주제0 순열과 조합' },
  { id: 's01', name: '주제1 경우의 수' },
  { id: 's02', name: '주제2 이항정리와 이항계수의 성질' },
  { id: 's03', name: '주제3 확률의 계산' },
  { id: 's04', name: '주제4 조건부확률' },
  { id: 's05', name: '주제5 사건의 독립과 종속' },
  { id: 's06', name: '주제6 이산확률변수와 이항분포' },
  { id: 's07', name: '주제7 연속확률변수와 정규분포' },
  { id: 's08', name: '주제8 표본의 추출과 모평균의 추정' },
  { id: 's09', name: '주제9 모비율의 추정' },
];

// 드릴 제로 1·2 확률과 통계 (두 권의 단원 구성이 같다)
const DRILLZERO_STATS = [
  { id: 'c1', name: 'Ch.1 경우의 수' },
  { id: 'c2', name: 'Ch.2 이항정리와 이항계수의 성질' },
  { id: 'c3', name: 'Ch.3 확률의 계산' },
  { id: 'c4', name: 'Ch.4 조건부확률, 독립과 종속' },
  { id: 'c5', name: 'Ch.5 이산확률변수와 이항분포' },
  { id: 'c6', name: 'Ch.6 연속확률변수와 정규분포' },
  { id: 'c7', name: 'Ch.7 통계적 추정' },
];

export const SERIES = [
  { id: 'sbg', name: '수분감', match: ['수분감'], subjects: ALL, sections: DEFAULT_SECTIONS, units: { algebra: SBG_ALGEBRA, calc1: SBG_CALC1, stats: SBG_STATS }, times: STEP_TIMES },
  { id: 'neuron', name: '뉴런', match: ['뉴런'], subjects: ALL, sections: DEFAULT_SECTIONS, units: { algebra: [], calc1: [], stats: [] }, times: STEP_TIMES },
  { id: 'synapse', name: '시냅스', match: ['시냅스'], subjects: ALL, sections: DEFAULT_SECTIONS, units: { algebra: [], calc1: [], stats: [] }, times: STEP_TIMES },
  {
    // '드릴제로'만 적힌 할 일은 1권으로 본다 (2권은 '드릴제로2'라고 적어야 한다)
    id: 'drillzero1', name: '드릴 제로 1', match: ['드릴제로1', '드릴제로'], subjects: ['stats'], sections: ['문제'],
    units: { algebra: [], calc1: [], stats: DRILLZERO_STATS }, times: [[10, 5, 5]],
  },
  {
    id: 'drillzero2', name: '드릴 제로 2', match: ['드릴제로2'], subjects: ['stats'], sections: ['문제'],
    units: { algebra: [], calc1: [], stats: DRILLZERO_STATS }, times: [[10, 5, 5]],
  },
];
