// 수분감(현우진 수능 기출 문제집) 책과 단원 목록 (브라우저·서버 공용)
//
// 단원은 목차 사진을 받으면 채운다. 단원마다 { id, name } 하나씩.
//   id:   한 번 정하면 바꾸지 않는다 (기록이 이 id에 붙어 있다). 영어 소문자·숫자·- 로 20자 이내.
//   name: 화면에 보이는 단원 이름. 나중에 고쳐도 기록은 그대로다.
// 예) { id: 'a01', name: '지수와 로그' }
//
// match: 진도표 할 일에 '수분감'과 이 낱말이 같이 있으면 이 책으로 본다.

export const BOOKS = [
  { id: 'algebra', name: '대수', short: '대수', match: ['대수'], units: [] },
  { id: 'calc1', name: '미적분Ⅰ', short: '미적Ⅰ', match: ['미적', '미분', '적분'], units: [] },
  { id: 'stats', name: '확률과 통계', short: '확통', match: ['확통', '확률', '통계'], units: [] },
];

export const STEPS = [1, 2];
