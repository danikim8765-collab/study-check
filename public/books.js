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

export const SUBJECTS = [
  { id: 'algebra', name: '대수', short: '대수', match: ['대수'] },
  { id: 'calc1', name: '미적분Ⅰ', short: '미적Ⅰ', match: ['미적', '미분', '적분'] },
  { id: 'stats', name: '확률과 통계', short: '확통', match: ['확통', '확률', '통계'] },
];

export const DEFAULT_SECTIONS = ['STEP 1', 'STEP 2'];
export const MAX_SECTIONS = 6;

const ALL = ['algebra', 'calc1', 'stats'];

export const SERIES = [
  { id: 'sbg', name: '수분감', match: ['수분감'], subjects: ALL, sections: DEFAULT_SECTIONS, units: { algebra: [], calc1: [], stats: [] } },
  { id: 'neuron', name: '뉴런', match: ['뉴런'], subjects: ALL, sections: DEFAULT_SECTIONS, units: { algebra: [], calc1: [], stats: [] } },
  { id: 'synapse', name: '시냅스', match: ['시냅스'], subjects: ALL, sections: DEFAULT_SECTIONS, units: { algebra: [], calc1: [], stats: [] } },
  {
    // 드릴 제로 1 확률과 통계 (드릴 제로 2가 들어오면 '드릴제로'만 적힌 할 일은 1권으로 본다)
    id: 'drillzero1', name: '드릴 제로 1', match: ['드릴제로1', '드릴제로'], subjects: ['stats'], sections: ['문제'],
    units: {
      algebra: [], calc1: [],
      stats: [
        { id: 'c1', name: 'Ch.1 경우의 수' },
        { id: 'c2', name: 'Ch.2 이항정리와 이항계수의 성질' },
        { id: 'c3', name: 'Ch.3 확률의 계산' },
        { id: 'c4', name: 'Ch.4 조건부확률, 독립과 종속' },
        { id: 'c5', name: 'Ch.5 이산확률변수와 이항분포' },
        { id: 'c6', name: 'Ch.6 연속확률변수와 정규분포' },
        { id: 'c7', name: 'Ch.7 통계적 추정' },
      ],
    },
  },
];
