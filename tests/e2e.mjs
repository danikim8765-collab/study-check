// 학생 폰 + 부모님 폰 두 개를 띄워서 실제 흐름을 확인 (npm run test:e2e)
// 로컬 Cloudflare(wrangler pages dev + D1)에서 돌고, 시계는 2027-01-06 20:00 (KST)로 고정.
// BASE_URL을 주면 그 주소(실제 배포)에 대고 돌린다. 이때는 시계를 고정하지 않는다.
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require('/opt/node-tools/node_modules/playwright')); }

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const SHOTS = process.env.SHOTS || '';
const NOW = '2027-01-06T20:00:00+09:00';
const PORT = 8788;

// 깨끗한 로컬 DB로 서버 띄우기
const persist = mkdtempSync(path.join(os.tmpdir(), 'studycheck-'));
const wrangler = path.join(ROOT, 'node_modules/.bin/wrangler');
const wenv = { ...process.env, WRANGLER_SEND_METRICS: 'false' };
execFileSync(wrangler, ['d1', 'execute', 'study-check', '--local', '--persist-to', persist, '--file', 'schema.sql'], { cwd: ROOT, env: wenv, stdio: 'ignore' });
// 테스트용 정답: 수분감 대수 '삼각함수'(a2) STEP 1·2
const ansDir = mkdtempSync(path.join(os.tmpdir(), 'studycheck-ans-'));
const ansFile = path.join(ansDir, 'sbg-algebra.json');
const importAnswers = (step1, data = null) => {
  writeFileSync(ansFile, JSON.stringify(data || { book: 'sbg-algebra', units: { a2: { 1: { start: 1, answers: step1 }, 2: { start: 1, answers: '② 100 ④' } } } }));
  execFileSync(process.execPath, [path.join(ROOT, 'tools/answers.mjs'), '--apply', 'local', '--persist-to', persist, ansFile], { cwd: ROOT, env: wenv, stdio: 'ignore' });
};
importAnswers('③ 12 ① 7 ⑤');
const server = spawn(wrangler, ['pages', 'dev', '--port', String(PORT), '--persist-to', persist, '--binding', `TEST_NOW=${NOW}`],
  { cwd: ROOT, env: wenv, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d; });
server.stderr.on('data', (d) => { serverLog += d; });
const BASE = `http://127.0.0.1:${PORT}/`;
for (let i = 0; ; i++) {
  try { const r = await fetch(`${BASE}api/state`); if (r.ok) break; } catch { /* 아직 */ }
  if (i > 120) { console.log(serverLog); throw new Error('wrangler 서버가 안 떠요'); }
  await new Promise((r) => setTimeout(r, 500));
}
const URL_ = `${BASE}?poll=1000`;

// 수분감 대수의 실제 목차(주제 12개) 대신 테스트용 단원 2개를 넣어서 띄운다
const { readFileSync } = await import('node:fs');
const booksJs = readFileSync(path.join(ROOT, 'public/books.js'), 'utf8')
  .replace("match: ['수분감'], subjects: ALL, sections: DEFAULT_SECTIONS, units: { algebra: SBG_ALGEBRA",
    "match: ['수분감'], subjects: ALL, sections: DEFAULT_SECTIONS, units: { algebra: [{ id: 'a1', name: '지수와 로그' }, { id: 'a2', name: '삼각함수' }]");
assert.ok(booksJs.includes("'a1'"), '테스트용 단원을 못 넣었어요');

const browser = await chromium.launch();
async function phone(viewport = { width: 390, height: 844 }, colorScheme = 'light') {
  const ctx = await browser.newContext({ viewport, colorScheme, deviceScaleFactor: Number(process.env.DPR || 1), locale: 'ko-KR', timezoneId: 'Asia/Seoul' });
  await ctx.route('**/books.js', (r) => r.fulfill({ contentType: 'text/javascript', body: booksJs }));
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  await page.goto(URL_);
  await page.waitForSelector('#loading', { state: 'hidden' });
  return page;
}
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }); };
const total = (page) => page.textContent('#totalAmount');
/** 로그인 창이 열리고 커서가 아이디 칸으로 옮겨 갈 때(50ms 뒤)까지 기다린다. 그 전에 치면 비밀번호가 아이디 칸에 들어갈 수 있다 */
const loginReady = async (page) => {
  await page.waitForSelector('#loginDialog[open]');
  await page.evaluate(() => new Promise((r) => setTimeout(r, 100)));
};
const step = (s) => console.log('✓', s);

try {
  const kid = await phone();
  const mom = await phone();

  // 1. 진도표 없음
  assert.match(await kid.textContent('#taskList'), /확정된 진도표가 없어요/);
  await shot(kid, '01-kid-empty');
  step('학생: 진도표 없음 안내');

  // 2. 학생이 엑셀 업로드 → 확정 요청
  await kid.click('.tab[data-view=plan]');
  await kid.setInputFiles('#planArea input[type=file]', path.join(ROOT, 'public', 'template.xlsx'));
  await kid.waitForSelector('text=올린 진도표 확인');
  assert.match(await kid.textContent('#planArea'), /3일 · 7개 항목/);
  await kid.fill('#planArea textarea', '첫 진도표예요');
  await shot(kid, '02-kid-upload-preview');
  await kid.click('text=확정 요청 보내기');
  await kid.waitForSelector('.req.pending');
  step('학생: 엑셀 업로드 후 확정 요청');

  // 3. 확정 전에는 할 일이 뜨지 않음
  await kid.click('.tab[data-view=day]');
  assert.match(await kid.textContent('#taskList'), /확정을 기다리고/);

  // 4. 엄마 계정 만들기 (계정이 하나도 없으면 바로 '계정 만들기')
  await mom.click('#roleBtn');
  await loginReady(mom);
  assert.match(await mom.textContent('#loginTitle'), /계정 만들기/);
  await mom.fill('#loginName', '엄마');
  await mom.fill('#pw1', 'secret123');
  await mom.fill('#pw2', 'secret123');
  await mom.click('#loginSubmit');
  assert.match(await mom.textContent('#loginError'), /부모님인지 학생인지/);
  await mom.click('.role-opt[data-role=parent]');
  assert.match(await mom.textContent('.role-opt[data-role=parent]'), /2자리 남음/);
  await shot(mom, '01b-signup');
  await mom.fill('#pw2', 'secret999');
  await mom.click('#loginSubmit');
  assert.match(await mom.textContent('#loginError'), /두 비밀번호가 달라요/);
  await mom.fill('#pw2', 'secret123');
  await mom.click('#loginSubmit');
  await mom.waitForSelector('#roleBtn.parent');
  assert.equal(await mom.textContent('#roleBtn'), '엄마 · 부모님');
  step('엄마: 계정 만들기 (아이디·부모님) → 부모님 모드');

  // 5. 학생 폰에서 엄마 아이디로 로그인 시도 → 틀림
  await kid.click('#roleBtn');
  await loginReady(kid);
  assert.match(await kid.textContent('#loginTitle'), /^로그인$/);
  assert.equal(await kid.isVisible('#pw2'), false);
  await kid.fill('#loginName', '엄마');
  await kid.fill('#pw1', 'guess1234');
  await kid.click('#loginSubmit');
  await kid.waitForFunction(() => document.querySelector('#loginError').textContent.length > 0);
  assert.match(await kid.textContent('#loginError'), /아이디나 비밀번호가 틀렸어요/);
  await kid.click('#loginSwitch');                         // 계정 만들기로 바꿔 보기
  assert.match(await kid.textContent('#loginTitle'), /계정 만들기/);
  assert.match(await kid.textContent('.role-opt[data-role=parent]'), /1자리 남음/);
  await kid.click('#loginCancel');
  step('학생: 틀린 비밀번호로 로그인 실패, 계정 만들기 자리 보기');

  // 6. 부모님이 확정 (두 번 눌러야 승인)
  await mom.click('.tab[data-view=plan]');
  await mom.waitForSelector('.req.pending');
  assert.match(await mom.textContent('#planBadge'), /1/);
  assert.match(await mom.textContent('.req.pending'), /첫 진도표예요/);
  await shot(mom, '03-mom-approve');
  await mom.click('.req.pending button.good');
  await mom.click('text=한 번 더 누르면 승인');
  await mom.waitForSelector('.req.approved');
  step('부모님: 진도표 확정');

  // 7. 학생 화면에 오늘(1/6) 할 일이 자동으로 뜸, 체크 버튼 없음
  await kid.click('.tab[data-view=day]');
  await kid.waitForSelector('#taskList .task');
  assert.match(await kid.textContent('#dayLabel'), /1월 6일 \(수\)/);
  assert.equal(await kid.locator('#taskList button').count(), 0);
  assert.match(await kid.textContent('#dayNote'), /부모님만/);
  await kid.click('#taskList .task >> nth=0', { force: true });
  assert.match(await kid.textContent('#dayResult'), /0\/2/);
  step('학생: 오늘 할 일 표시, 누를 수 없음');

  // 8. 부모님 체크: 오늘 2/2, 어제 1/2, 1/4 3/3
  await mom.click('.tab[data-view=day]');
  await mom.click('#taskList button.task >> nth=0');
  await mom.click('#taskList button.task >> nth=1');
  await mom.waitForFunction(() => document.querySelectorAll('#taskList .task.done').length === 2);
  assert.equal(await total(mom), '10,000원');
  await shot(mom, '04-mom-today-checked');
  await mom.click('#goYesterday');
  assert.match(await mom.textContent('#dayLabel'), /1월 5일/);
  await mom.click('#taskList button.task >> nth=0');
  await mom.waitForFunction(() => document.querySelectorAll('#taskList .task.done').length === 1);
  assert.match(await mom.textContent('#dayResult'), /1\/2 완료 · 50%.*0원/);
  await mom.click('#prevDay');
  for (let i = 0; i < 3; i++) await mom.click(`#taskList button.task >> nth=${i}`);
  await mom.waitForFunction(() => document.querySelectorAll('#taskList .task.done').length === 3);
  assert.equal(await total(mom), '20,000원');
  // 미래(1/7 이후)는 없음 → 다음 버튼은 1/6에서 막힘
  step('부모님: 날짜별 체크, 금액 계산');

  // 9. 실수 취소
  await mom.click('#taskList button.task >> nth=2');
  await mom.waitForFunction(() => document.querySelectorAll('#taskList .task.done').length === 2);
  assert.equal(await total(mom), '10,000원'); // 2/3 = 66% → 0원
  await mom.click('#taskList button.task >> nth=2');
  await mom.waitForFunction(() => document.querySelectorAll('#taskList .task.done').length === 3);
  step('부모님: 체크 취소/재체크');

  // 10. 학생 폰에 실시간 반영
  await kid.waitForFunction(() => document.querySelector('#totalAmount').textContent === '20,000원');
  assert.equal(await kid.isVisible('#totalBox'), false);        // 할 일 화면에는 쌓인 금액이 안 보임
  await kid.click('.tab[data-view=history]');
  assert.equal(await kid.isVisible('#totalBox'), true);         // 기록 탭에서만
  await kid.click('.tab[data-view=day]');
  await shot(kid, '05-kid-today');
  await kid.click('.tab[data-view=history]');
  const rows = await kid.locator('#historyList .hrow').allTextContents();
  assert.equal(rows.length, 3);
  assert.match(rows[0], /1\/6.*2\/2.*10,000원/);
  assert.match(rows[1], /1\/5.*1\/2.*0원/);
  assert.match(rows[2], /1\/4.*3\/3.*10,000원/);
  await shot(kid, '06-kid-history');
  step('학생: 누적 금액·날짜별 기록 실시간 반영');

  // 11. 학생이 서버에 직접 체크/승인을 보내도 거부됨
  const denied = await kid.evaluate(async () => {
    const post = (p, body, token) => fetch(p, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }).then((r) => r.status);
    const reqs = await fetch('api/state').then((r) => r.json());
    return [
      await post('api/check', { date: '2027-01-05', taskId: 'x', on: true }),
      await post('api/check', { date: '2027-01-05', taskId: 'x', on: true }, 'fake-token'),
      await post(`api/requests/${reqs.requests[0].id}/decide`, { status: 'approved' }),
      await post('api/account/signup', { name: '아빠', role: 'parent', password: 'dadpass1' }),   // 두 번째 부모님 자리
      await post('api/account/signup', { name: '가짜', role: 'parent', password: 'kidpassword' }), // 부모님은 2명까지
      await post('api/account/signup', { name: '엄마', role: 'student', password: 'kidpassword' }), // 아이디 겹침
      await post('api/account/signup', { name: 'ab', role: 'admin', password: 'kidpassword' }),
      await post('api/account/signup', { name: '너무긴아이디입니다열세글자', role: 'student', password: 'kidpassword' }),
    ];
  });
  assert.deepEqual(denied, [403, 403, 403, 200, 409, 409, 400, 400]);
  step('학생: 서버에 직접 체크·승인 → 거부, 계정은 부모님 2·학생 1까지');

  // 11-2. 부모님도 미래 날짜는 체크 불가 (서버에서 막음)
  const future = await mom.evaluate(async () => {
    const token = localStorage.getItem('studycheck.token');
    const st = await fetch('api/state').then((r) => r.json());
    const id = st.plan['2027-01-06'][0].id;
    return [
      await fetch('api/check', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ date: '2027-01-07', taskId: id, on: true }) }).then((r) => r.status),
      st.isParent,
    ];
  });
  assert.deepEqual(future, [400, false]); // state는 토큰 없이 불렀으니 isParent=false
  step('서버: 미래 날짜 체크 거부');

  // 12. 학생 계획 수정 요청 (1/5 항목 하나 삭제 + 1/7 추가) → 부모님 확인
  await kid.click('.tab[data-view=plan]');
  await kid.click('text=날짜 골라서 고치기');
  await kid.fill('#planArea input[type=date]', '2027-01-05');
  await kid.dispatchEvent('#planArea input[type=date]', 'change');
  await kid.waitForSelector('text=1월 5일 (화) 할 일');
  await kid.click('.edit-row >> nth=1 >> button');
  await kid.click('text=이 날짜 변경 담기');
  await kid.click('text=날짜 골라서 고치기');
  await kid.fill('#planArea input[type=date]', '2027-01-07');
  await kid.dispatchEvent('#planArea input[type=date]', 'change');
  await kid.waitForSelector('text=1월 7일 (목) 할 일');
  await kid.fill('.edit-row >> nth=0 >> input >> nth=0', '수학');
  await kid.fill('.edit-row >> nth=0 >> input >> nth=1', '2단원 개념');
  await kid.click('text=이 날짜 변경 담기');
  assert.match(await kid.textContent('#planArea'), /담은 변경 2일/);
  await kid.fill('#planArea textarea', '영어 단어 줄이고 싶어요');
  await shot(kid, '07-kid-change-draft');
  await kid.click('text=승인 요청 보내기');
  await kid.waitForSelector('.req.pending');
  step('학생: 수정 요청');

  await mom.click('.tab[data-view=plan]');
  await mom.waitForSelector('.req.pending');
  const reqText = await mom.textContent('.req.pending');
  assert.match(reqText, /영어 단어 줄이고 싶어요/);
  assert.match(reqText, /− \[영어\] 단어 Day 3~4 외우기/);
  assert.match(reqText, /\+ \[수학\] 2단원 개념/);
  await shot(mom, '08-mom-change-request');
  await mom.click('.req.pending button.bad');
  await mom.waitForSelector('.req.rejected');
  step('부모님: 수정 요청 확인 후 거절');

  // 거절됐으니 진도표 그대로
  await kid.click('.tab[data-view=day]');
  await kid.click('#goYesterday');
  assert.equal(await kid.locator('#taskList .task').count(), 2);

  // 13. 다시 요청 → 승인 → 1/7 생김, 1/5는 1/1 = 100%
  await kid.click('.tab[data-view=plan]');
  await kid.click('text=날짜 골라서 고치기');
  await kid.fill('#planArea input[type=date]', '2027-01-05');
  await kid.dispatchEvent('#planArea input[type=date]', 'change');
  await kid.waitForSelector('text=1월 5일 (화) 할 일');
  await kid.click('.edit-row >> nth=1 >> button');
  await kid.click('text=이 날짜 변경 담기');
  await kid.click('text=승인 요청 보내기');
  await mom.waitForSelector('.req.pending');
  assert.match(await mom.textContent('.req.pending'), /체크됐던 항목|− \[영어\]/);
  await mom.click('.req.pending button.good');
  await mom.click('text=한 번 더 누르면 승인');
  await mom.waitForFunction(() => !document.querySelector('.req.pending'));
  await kid.waitForFunction(() => document.querySelector('#totalAmount').textContent === '30,000원');
  step('부모님: 승인 → 진도표 반영, 금액 재계산 (30,000원)');

  // 14. 다음 날로 넘어가도 지난 날 체크 가능 (1/8에 1/6 체크 상태 확인)
  // 15. 부모님 로그아웃 → 체크 버튼 사라짐
  await mom.click('#planArea button:has-text("로그아웃")');
  await mom.waitForSelector('#roleBtn:not(.parent)');
  await mom.click('.tab[data-view=day]');
  assert.equal(await mom.locator('#taskList button').count(), 0);
  step('부모님: 로그아웃하면 체크 불가');

  // 16. 다시 로그인 (아이디 앞뒤 띄어쓰기는 상관없음)
  await mom.click('#roleBtn');
  await loginReady(mom);
  await mom.fill('#loginName', ' 엄마 ');
  await mom.fill('#pw1', 'secret123');
  await mom.click('#loginSubmit');
  await mom.waitForSelector('#roleBtn.parent');
  assert.ok(await mom.locator('#taskList button').count() > 0);
  const who = await mom.evaluate(() => fetch('api/state').then((r) => r.json()).then((st) => [
    [...new Set(Object.values(st.checkedBy).flatMap((d) => Object.values(d)))],
    st.requests.filter((r) => r.status === 'approved').map((r) => r.decidedBy),
    st.accounts.map((a) => `${a.name}:${a.role}`),
  ]));
  assert.deepEqual(who, [['엄마'], ['엄마', '엄마'], ['엄마:parent', '아빠:parent']]);
  assert.ok(await mom.locator('#taskList .time .by:text-is("엄마")').count() > 0); // 체크한 사람
  step('부모님: 다시 로그인, 체크·승인에 누가 했는지 남음');

  // 16-2. 엄마가 아빠 계정 지우기 (두 번 눌러야), 자기 계정은 못 지움
  await mom.click('.tab[data-view=plan]');
  await mom.click('.acct:has-text("아빠") button');
  await mom.click('.acct:has-text("아빠") button:has-text("한 번 더")');
  await mom.waitForFunction(() => !document.querySelector('#accountCard').textContent.includes('아빠'));
  await mom.locator('#accountCard').scrollIntoViewIfNeeded();
  await shot(mom, '08b-accounts');
  assert.equal(await mom.locator('.acct:has-text("엄마") button:has-text("지우기")').count(), 0);
  const selfDel = await mom.evaluate(() => fetch('api/account/delete', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${localStorage.getItem('studycheck.token')}` },
    body: JSON.stringify({ name: '엄마' }),
  }).then((r) => r.status));
  assert.equal(selfDel, 400);
  const kidDel = await kid.evaluate(() => fetch('api/account/delete', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '엄마' }) }).then((r) => r.status));
  assert.equal(kidDel, 403);
  await mom.click('.tab[data-view=day]');
  step('엄마: 다른 계정 지우기 (자기 계정·학생 폰은 못 지움)');

  // 17. 비밀번호 계속 틀리면 막힘 (한 시간에 IP당 10번)
  const codes = await kid.evaluate(async () => {
    const out = [];
    for (let i = 0; i < 11; i++) {
      out.push(await fetch('api/account/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '엄마', password: `guess${i}xx` }) }).then((r) => r.status));
    }
    return out;
  });
  assert.equal(codes.filter((c) => c === 401).length, 9); // 앞에서 1번 틀렸으니 9번 더
  assert.equal(codes.at(-1), 429);
  step('학생: 비밀번호 계속 틀리면 1시간 잠김');

  // ---------------- 수분감 O/△/X ----------------

  // 18. 1/6 할 일에 수분감 항목 추가 (요청 → 승인)
  await kid.click('.tab[data-view=plan]');
  await kid.click('text=날짜 골라서 고치기');
  await kid.fill('#planArea input[type=date]', '2027-01-06');
  await kid.dispatchEvent('#planArea input[type=date]', 'change');
  await kid.waitForSelector('text=1월 6일 (수) 할 일');
  await kid.click('text=+ 항목 추가');
  await kid.fill('.edit-row >> nth=2 >> input >> nth=0', '수학');
  await kid.fill('.edit-row >> nth=2 >> input >> nth=1', '수분감 대수 지수와 로그 STEP 1');
  await kid.click('text=이 날짜 변경 담기');
  await kid.click('text=승인 요청 보내기');
  await mom.click('.tab[data-view=plan]');
  await mom.waitForSelector('.req.pending');
  await mom.click('.req.pending button.good');
  await mom.click('text=한 번 더 누르면 승인');
  await mom.waitForFunction(() => !document.querySelector('.req.pending'));
  const checksBefore = await kid.evaluate(() => fetch('api/state').then((r) => r.json()).then((s) => JSON.stringify(s.checks)));

  // 19. 학생: 할 일의 수분감 항목에서 바로 그 단원 기록 화면으로 (할 일에 단원 이름이 있음)
  await kid.click('.tab[data-view=day]');
  await kid.click('#goToday');
  await kid.waitForSelector('.ox-taskbtn');
  assert.equal(await kid.locator('.ox-taskbtn').count(), 1); // 수분감 항목에만
  assert.match(await kid.textContent('.ox-taskline'), /기록한 문제 없음/);
  assert.equal(await kid.textContent('.ox-taskbtn'), 'O/X 기록 ›'); // 이 단원은 정답이 없음
  await shot(kid, '09-kid-task-ox');
  await kid.click('.ox-taskbtn');
  await kid.waitForSelector('.ox-unit');
  assert.equal(await kid.textContent('.ox-h1'), '지수와 로그');
  assert.equal(await kid.isVisible('#totalBox'), false); // 용돈 카드는 안 보임
  assert.match(await kid.textContent('.ox-banner'), /1월 6일 \(수\) 할 일에서 왔어요/);
  assert.match(await kid.textContent('.ox-date'), /1월 6일/);
  await kid.click('.ox-back');                            // 뒤로 → 그 책 첫 화면
  await kid.waitForSelector('.ox-home');
  assert.match(await kid.textContent('.ox-chip.on'), /수분감/);
  assert.match(await kid.textContent('.ox-seg .on'), /대수/);
  assert.deepEqual(await kid.locator('.ox-chip:not(.add)').allTextContents(), ['수분감', '뉴런', '시냅스', '드릴 제로 1', '드릴 제로 2']);
  assert.match(await kid.textContent('.ox-banner'), /할 일에서 왔어요/);
  await kid.click('.ox-row:has-text("지수와 로그")');
  await kid.waitForSelector('.ox-unit');
  assert.match(await kid.textContent('.ox-date'), /1월 6일/);
  step('학생: 할 일의 수분감 항목 → 그 단원 기록 화면 바로');

  // 20. STEP 1 문제 수 → 번호 칸 → ✕ △ 찍고, 10번까지 빈칸 ○
  await kid.fill('.ox-card:has-text("STEP 1") .ox-count input', '12');
  await kid.press('.ox-card:has-text("STEP 1") .ox-count input', 'Enter');
  await kid.waitForFunction(() => document.querySelectorAll('.ox-card:first-of-type .ox-cell, .ox-grid .ox-cell').length === 12);
  const cell = (n) => `.ox-cell[data-num="${n}"]`;
  assert.match(await kid.getAttribute(cell(1), 'class'), /sel/);   // 처음엔 아직 안 찍은 첫 번호가 골라져 있음
  assert.equal(await kid.locator('.ox-brush.b-E').isDisabled(), true);
  await kid.click(cell(3));                       // 번호 먼저 고르고
  await kid.click('.ox-brush.b-X');               // 표시 누르면 저장 → 다음 번호로
  await kid.waitForFunction(() => document.querySelector('.ox-cell[data-num="4"]').classList.contains('sel'));
  assert.match(await kid.getAttribute(cell(3), 'class'), /r-X/);
  assert.match(await kid.textContent('.ox-markpad .ox-pad-head'), /4번/);
  await kid.click(cell(7));
  await kid.click('.ox-brush.b-X');
  await kid.click(cell(5));
  await kid.click('.ox-brush.b-T');
  await kid.click(cell(9));
  await kid.click('.ox-brush.b-X');
  await kid.click(cell(9));
  assert.match(await kid.getAttribute('.ox-brush.b-X', 'class'), /on/); // 지금 표시가 켜져 보임
  await kid.click('.ox-brush.b-E');               // 지우기
  assert.match(await kid.getAttribute(cell(9), 'class'), /r-none/);
  assert.match(await kid.getAttribute(cell(9), 'class'), /sel/);    // 지우면 그 번호에 그대로
  await kid.fill('.ox-fill input', '10');
  await kid.press('.ox-fill input', 'Enter');
  await kid.click('text=빈칸 ○로 채우기');
  await kid.waitForSelector('.ox-save.ok');
  const classes = await kid.$$eval('.ox-cell', (els) => els.map((e) => e.className.match(/r-(\w+)/)[1]).join(''));
  assert.equal(classes, 'OOXOTOXOOOnonenone'.replace(/none/g, 'none'));
  assert.match(await kid.textContent('.ox-card:has-text("STEP 1") .ox-mini'), /10\/12 · ✕ 2 · △ 1 · ○ 7/);
  await shot(kid, '10-kid-unit');
  step('학생: 문제 수 입력 → 번호 칸 → ✕△○ 찍기, 빈칸 ○ 채우기, 자동 저장');

  // 21. 학생 화면을 새로 열어도 그대로 (서버에 저장됨), 부모님 체크는 그대로
  await kid.reload();
  await kid.waitForSelector('#loading', { state: 'hidden' });
  await kid.click('.tab[data-view=ox]');
  await kid.waitForSelector('.ox-home');
  assert.match(await kid.textContent('.ox-stats'), /10.*7.*1.*2/);
  await shot(kid, '11-kid-ox-home');
  const checksAfter = await kid.evaluate(() => fetch('api/state').then((r) => r.json()).then((s) => JSON.stringify(s.checks)));
  assert.equal(checksAfter, checksBefore);
  step('학생: 새로고침해도 기록 유지, 부모님 체크에는 영향 없음');

  // 22. 부모님: 할 일 카드에 그날 푼 문제 수, 오답 탭은 볼 수만
  await mom.click('.tab[data-view=day]');
  await mom.click('#goToday');
  await mom.waitForFunction(() => /이날 푼 문제 10 · ✕ 2 · △ 1/.test(document.querySelector('#taskList').textContent));
  assert.equal(await mom.locator('.ox-taskbtn').count(), 0);
  await shot(mom, '12-mom-task-ox');
  await mom.click('.tab[data-view=ox]');
  await mom.click('.ox-row:has-text("지수와 로그")');
  await mom.waitForSelector('.ox-unit');
  assert.equal(await mom.locator('button.ox-cell').count(), 0);
  assert.equal(await mom.locator('.ox-brushbar').count(), 0);
  assert.equal(await mom.locator('div.ox-cell').count(), 12);
  assert.match(await mom.textContent('.ox-unit'), /볼 수만/);
  const momPost = await mom.evaluate(async () => {
    const token = localStorage.getItem('studycheck.token');
    return fetch('api/ox', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ changes: [{ t: 'mark', book: 'sbg-algebra', unit: 'a1', step: 1, num: 1, round: 0, res: 'X', date: '2027-01-06' }] }) }).then((r) => r.status);
  });
  assert.equal(momPost, 403);
  step('부모님: 그날 푼 문제·틀린 수 확인, O/X는 볼 수만 (서버도 거부)');

  // 23. 서버: 미래 날짜·이상한 값 거부, 학생이 O/X API로 부모님 체크는 못 함
  const bad = await kid.evaluate(async () => {
    const post = (changes) => fetch('api/ox', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ changes }) }).then((r) => r.status);
    const m = { t: 'mark', book: 'sbg-algebra', unit: 'a1', step: 1, num: 11, round: 0, res: 'X', date: '2027-01-06' };
    return [
      await post([{ ...m, date: '2027-01-07' }]),
      await post([{ ...m, res: 'Z' }]),
      await post([{ ...m, book: 'nope' }]),
      await post([{ ...m, step: 7 }]),
      await post([{ t: 'check', date: '2027-01-06', taskId: 'x' }]),
    ];
  });
  assert.deepEqual(bad, [400, 400, 400, 400, 400]);
  step('서버: 잘못된 O/X 기록 거부');

  // 24. 다시 볼 문제: ✕·△ 3개 → 3번 ○ → 빠짐 → 되돌리기 → 다시 ○
  await kid.click('.ox-row:has-text("다시 볼 문제")');
  await kid.waitForSelector('.ox-review');
  assert.equal(await kid.locator('.ox-rv').count(), 3);
  await shot(kid, '13-kid-review');
  await kid.click('.ox-rv:has-text("3번") .ox-pick.p-O');
  await kid.waitForFunction(() => document.querySelectorAll('.ox-rv').length === 2);
  await kid.click('.toast-act');
  await kid.waitForFunction(() => document.querySelectorAll('.ox-rv').length === 3);
  await kid.click('.ox-rv:has-text("3번") .ox-pick.p-O');
  await kid.click('.ox-rv:has-text("7번") .ox-pick.p-T');  // △는 남음
  await kid.waitForFunction(() => document.querySelectorAll('.ox-rv').length === 2);
  assert.match(await kid.textContent('.ox-rv:has-text("7번") .ox-hist'), /✕ 1\/6.*→.*△ 1\/6/);
  await kid.waitForSelector('.ox-save.ok');
  assert.match(await kid.textContent('.ox-review'), /다시 본 2문제 중 1문제를 맞혔어요/);
  step('학생: 다시 볼 문제 → 다시 본 결과 기록, 되돌리기');

  // 25. 날짜별 기록 (부모님 폰에도 반영)
  await kid.click('.ox-back');
  await kid.click('.ox-row:has-text("날짜별 기록")');
  assert.match(await kid.textContent('.ox-day'), /1\/6 \(수\).*10문제.*✕ 2.*△ 1/);
  assert.doesNotMatch(await kid.textContent('#oxArea'), /정답률|%/); // 정답률은 안 냄
  await mom.click('.ox-back');
  await mom.waitForFunction(() => /다시 볼 문제.*2문제/.test(document.querySelector('.ox-home').textContent));
  step('날짜별 기록, 부모님 폰에 실시간 반영');

  // ---------------- 직접 추가한 책 ----------------

  // 26. 뉴런·시냅스는 단원 준비 중, 책 추가
  await kid.click('.ox-back');
  await kid.click('.ox-chip:has-text("뉴런")');
  assert.match(await kid.textContent('.ox-empty'), /단원 목록을 준비하고 있어요/);
  assert.equal(await kid.locator('text=책 고치기').count(), 0); // 기본 책은 못 고침
  await kid.click('.ox-chip.add');
  await kid.waitForSelector('.ox-edit');
  await kid.fill('.ox-edit input[aria-label="책 이름"]', '수분감');
  await kid.click('.ox-toggle:has-text("대수")');
  await kid.click('.ox-actions .ox-btn:not(.gray)');
  await kid.waitForFunction(() => /이미 있어요/.test(document.querySelector('#toast').textContent));
  await kid.fill('.ox-edit input[aria-label="책 이름"]', '쎈');
  await kid.click('.ox-preset:has-text("A·B·C")');
  await kid.fill('.ox-bulk', '다항식\n방정식과 부등식\n');
  assert.equal(await kid.locator('.ox-edittime').count(), 3);         // 구분마다 문제 타이머 시간
  await kid.selectOption('select[aria-label="구분 1 한 문제에 쓸 시간"]', '3');
  await kid.selectOption('select[aria-label="구분 3 한 문제에 쓸 시간"]', '15');
  await kid.selectOption('select[aria-label="구분 3 더 받을 시간"]', '10');
  await kid.selectOption('select[aria-label="구분 3 몇 문제마다 답을 넣을지"]', '1');
  await shot(kid, '14-kid-add-book');
  await kid.click('.ox-actions .ox-btn:not(.gray)');
  await kid.waitForSelector('.ox-home .ox-chip.on:has-text("쎈")');
  assert.equal(await kid.locator('.ox-home .ox-seg').count(), 0); // 과목이 하나면 과목 고르기 없음
  assert.deepEqual(await kid.locator('.ox-row-title').allTextContents(), ['다시 볼 문제', '날짜별 기록', '다항식', '방정식과 부등식', '책 고치기']);
  step('학생: 책 추가 (이름 겹침 막기, 과목·구분·단원 한 번에)');

  // 27. 추가한 책에 기록: 구분 A·B·C
  const times = () => kid.locator('.ox-dock .ox-timer select').evaluateAll((l) => l.map((x) => x.value)); // [한 문제, 더 하기, 답 몇 개씩]
  await kid.click('.ox-row:has-text("다항식")');
  await kid.waitForSelector('.ox-unit');
  assert.deepEqual(await kid.locator('.ox-step .ox-card-title').allTextContents(), ['A', 'B', 'C']);
  await kid.fill('.ox-step[data-step="2"] .ox-count input', '4');
  await kid.press('.ox-step[data-step="2"] .ox-count input', 'Enter');
  await kid.click('.ox-step[data-step="2"] .ox-cell[data-num="2"]');
  await kid.click('.ox-brush.b-X');
  await kid.waitForSelector('.ox-step[data-step="2"] .ox-cell.sel[data-num="3"]');
  await kid.waitForSelector('.ox-save.ok');
  assert.deepEqual(await times(), ['10', '5', '5']);
  await kid.fill('.ox-step[data-step="3"] .ox-count input', '2');
  await kid.press('.ox-step[data-step="3"] .ox-count input', 'Enter');
  await kid.click('.ox-step[data-step="3"] .ox-cell[data-num="1"]');
  assert.deepEqual(await times(), ['15', '10', '1']);                // 책 추가할 때 정한 시간
  await kid.waitForSelector('.ox-save.ok');
  await kid.click('.ox-back');
  assert.match(await kid.textContent('.ox-row:has-text("다시 볼 문제")'), /1문제/);
  step('학생: 추가한 책에 기록 (A·B·C 구분)');

  // 28. 책 고치기: 이름 바꾸고 확통 추가 → 기록은 그대로
  await kid.click('.ox-row:has-text("책 고치기")');
  await kid.fill('.ox-edit input[aria-label="책 이름"]', '쎈 수학');
  await kid.click('.ox-toggle:has-text("확률과 통계")');
  await kid.fill('.ox-bulk', '순열과 조합');
  await kid.click('.ox-actions .ox-btn:not(.gray)');
  await kid.waitForSelector('.ox-home .ox-chip.on:has-text("쎈 수학")');
  assert.deepEqual(await kid.locator('.ox-home .ox-seg button').allTextContents(), ['대수', '확통']);
  assert.match(await kid.textContent('.ox-home'), /순열과 조합/);
  await kid.click('.ox-seg button:has-text("대수")');
  assert.match(await kid.textContent('.ox-row:has-text("다항식")'), /1\/6 · ✕ 1/);
  assert.deepEqual(await mom.evaluate(() => fetch('api/state').then((r) => r.json()).then((st) => st.ox.books[0].times)), [[3, 5, 1], [10, 5, 5], [15, 10, 1]]); // 다른 기기에서도 같은 시간
  step('학생: 책 이름 바꾸고 과목 추가, 기록 유지');

  // 마지막으로 보던 책·과목은 앱을 새로 열어도 그대로 (직접 추가한 책 포함)
  await kid.reload();
  await kid.waitForSelector('#loading', { state: 'hidden' });
  await kid.click('.tab[data-view=ox]');
  await kid.waitForSelector('.ox-home .ox-chip.on:has-text("쎈 수학")');
  assert.equal(await kid.textContent('.ox-home .ox-seg button.on'), '대수');
  step('학생: 새로고침해도 마지막으로 보던 책·과목부터');

  // 29. 부모님: 추가한 책을 볼 수만 (추가·고치기 없음, 서버도 거부)
  await mom.waitForSelector('.ox-chip:has-text("쎈 수학")');
  assert.equal(await mom.locator('.ox-chip.add').count(), 0);
  await mom.click('.ox-chip:has-text("쎈 수학")');
  assert.equal(await mom.locator('text=책 고치기').count(), 0);
  const momBook = await mom.evaluate(async () => {
    const token = localStorage.getItem('studycheck.token');
    return fetch('api/ox/books', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ op: 'save', book: { name: '몰래', subjects: ['algebra'], sections: ['A'], units: {} } }) }).then((r) => r.status);
  });
  assert.equal(momBook, 403);
  step('부모님: 추가한 책 보기만, 추가·고치기는 서버도 거부');

  // 30. 책 지우기 (두 번 눌러야), 기록도 같이 지워짐
  await kid.click('.ox-row:has-text("책 고치기")');
  await kid.click('.ox-btn.danger');
  await kid.click('text=한 번 더 누르면 지워져요');
  await kid.waitForSelector('.ox-home .ox-chip.on:has-text("수분감")');
  assert.equal(await kid.locator('.ox-chip:has-text("쎈")').count(), 0);
  const left = await kid.evaluate(() => fetch('api/state').then((r) => r.json()).then((st) => [st.ox.books.length, st.ox.marks.filter((m) => !m[0].startsWith('sbg-')).length]));
  assert.deepEqual(left, [0, 0]);
  const builtinDel = await kid.evaluate(() => fetch('api/ox/books', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op: 'delete', id: 'sbg' }) }).then((r) => r.status));
  assert.equal(builtinDel, 404);
  step('학생: 추가한 책 지우기 (기록도 같이), 기본 책은 못 지움');

  // ---------------- 정답 자동 채점 ----------------

  // 31. 정답은 학생 로그인 없이는 못 받음
  await kid.click('.ox-chip:has-text("수분감")');
  await kid.click('.ox-seg button:has-text("대수")');
  await kid.click('.ox-row:has-text("삼각함수")');
  await kid.waitForSelector('.ox-keyhint');
  assert.match(await kid.textContent('.ox-step[data-step="1"] .ox-mini'), /0\/5/); // 정답 수만큼 문제 수가 깔림
  const momToken = await mom.evaluate(() => localStorage.getItem('studycheck.token'));
  const locked = await kid.evaluate(async (token) => {
    return [
      await fetch('api/ox/answers').then((r) => r.status),
      await fetch('api/ox/answers', { headers: { authorization: `Bearer ${token}` } }).then((r) => r.status),
      await fetch('api/ox/answers', { headers: { authorization: 'Bearer fake' } }).then((r) => r.status),
    ];
  }, momToken);
  assert.deepEqual(locked, [403, 403, 403]);
  step('정답: 학생 로그인 없이는 못 받음 (부모님 토큰·가짜 토큰도 거부)');

  // 32. 학생 계정 만들기 (오답 화면에서 누르면 '학생'이 골라져 있음)
  await kid.click('.ox-keyhint .ox-btn');
  await loginReady(kid);
  assert.match(await kid.textContent('#loginTitle'), /계정 만들기/);
  assert.match(await kid.textContent('.role-opt.on'), /학생/);
  await kid.fill('#loginName', '도윤');
  await kid.fill('#pw1', 'study123');
  await kid.fill('#pw2', 'study123');
  await kid.click('#loginSubmit');
  await kid.waitForSelector('.ox-pad');
  assert.equal(await kid.locator('.ox-keyhint').count(), 0);
  assert.equal(await kid.textContent('#roleBtn'), '도윤');
  step('학생: 학생 계정 만들고 로그인 → 내 답 넣기 화면');

  // 33. 내 답 넣기: 처음 칸이 골라져 있고, 누르면 채점하고 다음 칸으로
  const cls1 = () => kid.$$eval('.ox-step[data-step="1"] .ox-cell', (els) => els.map((e) => (e.className.match(/r-(\w+)/)[1]) + (e.classList.contains('sel') ? '*' : '')).join(' '));
  assert.equal(await cls1(), 'none* none none none none');
  assert.equal(await kid.locator('.ox-keys.c .ox-key').count(), 5);
  await kid.click('.ox-key[aria-label="3번"]');                 // 1번 ③ 맞음
  await kid.waitForSelector('.ox-keys.n');                      // 2번은 단답형
  await kid.click('.ox-keys.n .ox-key:text-is("1")');
  await kid.click('.ox-keys.n .ox-key:text-is("2")');
  await kid.click('.ox-key.ok');                                // 2번 12 맞음
  await kid.click('.ox-key[aria-label="2번"]');                 // 3번 ② 틀림 (정답 ①)
  assert.match(await kid.textContent('.ox-pad-last'), /3번.*내 답 ②/);
  assert.doesNotMatch(await kid.textContent('.ox-dock'), /정답/);     // 틀려도 정답은 안 알려줌
  await kid.keyboard.type('8');                                 // 4번 키보드로 8 틀림 (정답 7)
  await kid.keyboard.press('Enter');
  await kid.click('.ox-key[aria-label="5번"]');                 // 5번 ⑤ 맞음
  assert.equal(await cls1(), 'O O X X O');
  assert.match(await kid.textContent('.ox-pad-head b'), /STEP 2 · 1번/); // 다음 구분으로 넘어감
  assert.equal(await kid.textContent('.ox-step[data-step="1"] .ox-cell[data-num="3"] .ox-mine'), '②');
  await kid.waitForSelector('.ox-save.ok');
  await shot(kid, '15-kid-answer-pad');
  step('학생: 내 답 넣으면 자동 채점 (객관식·단답형·키보드), 다음 문제로');

  // 34. 표시 찍기로 △ (맞았지만 헷갈림), 내 답은 남음
  await kid.click('.ox-seg.dock button:has-text("표시 찍기")');
  await kid.click('.ox-step[data-step="1"] .ox-cell[data-num="1"]');
  await kid.click('.ox-brush.b-T');
  assert.equal(await cls1(), 'T O* X X O'); // 찍고 나면 다음 번호(2번)로
  await kid.waitForSelector('.ox-save.ok');
  step('학생: 표시 찍기로 △ 바꾸기');

  // 35. 내 답은 학생 폰에만 (공개 state에는 없음)
  const ansShape = await kid.evaluate(async () => {
    const pub = await fetch('api/state').then((r) => r.json());
    const mine = await fetch('api/state', { headers: { authorization: `Bearer ${localStorage.getItem('studycheck.token')}` } }).then((r) => r.json());
    const pick = (st) => st.ox.marks.find((m) => m[1] === 'a2' && m[3] === 3);
    return [pick(pub).length, pick(mine)[8], pub.isStudent, mine.isStudent, pub.ox.keyed.length];
  });
  assert.deepEqual(ansShape, [8, '2', false, true, 2]);
  step('서버: 내 답·정답은 학생 로그인한 폰에만');

  // 36. 다시 볼 문제: 내 답과 '정답 보기'
  await kid.click('.ox-back');
  await kid.click('.ox-row:has-text("다시 볼 문제")');
  const rv3 = '.ox-rv:has-text("STEP 1 · 3번")';
  await kid.waitForSelector(rv3);
  assert.match(await kid.textContent(`${rv3} .ox-hist`), /내 답 ②/);
  assert.doesNotMatch(await kid.textContent(rv3), /정답 ①/);
  await kid.click(`${rv3} .ox-reveal`);
  assert.match(await kid.textContent(rv3), /정답 ①/);
  await shot(kid, '16-kid-review-answer');
  step('학생: 다시 볼 문제에서 내 답 확인, 정답은 눌러야 보임');

  // 37. 정답을 고치면 자동 채점한 기록만 다시 채점 (△는 그대로)
  importAnswers('③ 12 ① 8 ⑤');
  await kid.click('.ox-back');
  await kid.click('.ox-row:has-text("삼각함수")');
  await kid.waitForFunction(() => document.querySelector('.ox-step[data-step="1"] .ox-cell[data-num="4"]')?.className.includes('r-O'));
  assert.equal(await cls1().then((c) => c.replace(/\*/g, '')), 'T O X O O');
  step('정답 고치기: 자동 채점한 기록은 다시 채점, △는 그대로');

  // 38. 부모님 폰: 입력판 없음, 내 답도 안 보임
  await mom.click('.ox-chip:has-text("수분감")');
  await mom.click('.ox-seg button:has-text("대수")');
  await mom.click('.ox-row:has-text("삼각함수")');
  await mom.waitForSelector('.ox-unit');
  assert.equal(await mom.locator('.ox-dock, .ox-keyhint, .ox-mine').count(), 0);
  step('부모님: 결과만 보이고 입력판·내 답은 안 보임');

  // 39. 학생 로그아웃 → 정답 없음, 다시 로그인
  await kid.click('.ox-back');
  await kid.click('.ox-student .ox-btn');
  await kid.waitForSelector('.ox-student:has-text("학생 계정 로그인")');
  await kid.click('.ox-row:has-text("삼각함수")');
  await kid.waitForSelector('.ox-keyhint');
  assert.equal(await kid.locator('.ox-pad, .ox-mine').count(), 0);
  await kid.click('.ox-keyhint .ox-btn');
  await loginReady(kid);
  assert.match(await kid.textContent('#loginTitle'), /^로그인$/);            // 학생 자리는 찼으니 로그인
  assert.equal(await kid.isVisible('#loginSwitch'), true);                  // 부모님 자리 하나 남음 → 계정 만들기도 보임
  await kid.fill('#loginName', '도윤');
  await kid.fill('#pw1', 'study123');
  await kid.click('#loginSubmit');
  await kid.waitForSelector('.ox-pad');
  step('학생: 로그아웃하면 정답이 사라지고, 다시 로그인 (엄마 아이디 잠김과 따로)');

  // 40. 책마다 채점 방식: ○✕만 찍기로 바꾸면 입력판 없이 표시만, 부모님은 보기만
  await kid.click('.ox-back');
  await kid.waitForSelector('.ox-mode');
  assert.match(await kid.textContent('.ox-mode .ox-seg .on'), /내 답 넣어 채점/);
  await kid.click('.ox-mode button:has-text("○✕만 찍기")');
  await kid.waitForSelector('.ox-mode .ox-seg .on:has-text("○✕만 찍기")');
  await kid.locator('.ox-mode').scrollIntoViewIfNeeded();
  await shot(kid, '17-kid-mode');
  await kid.click('.ox-row:has-text("삼각함수")');
  await kid.waitForSelector('.ox-brushbar');
  assert.equal(await kid.locator('.ox-pad, .ox-keyhint').count(), 0);
  assert.deepEqual(await kid.locator('.ox-seg.dock button').allTextContents(), ['표시 찍기', '코멘트']); // 내 답 넣기는 없음
  assert.equal(await kid.textContent('.ox-step[data-step="1"] .ox-cell[data-num="3"] .ox-mine'), '②'); // 전에 넣은 내 답은 그대로
  await mom.click('.ox-back');
  await mom.waitForSelector('.ox-mode-ro:has-text("○✕만 찍기")', { timeout: 5000 });
  assert.equal(await mom.locator('.ox-mode button').count(), 0);
  const momMode = await mom.evaluate(() => fetch('api/ox', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${localStorage.getItem('studycheck.token')}` },
    body: JSON.stringify({ changes: [{ t: 'mode', book: 'sbg-algebra', mode: 'auto' }] }),
  }).then((r) => r.status));
  assert.equal(momMode, 403);
  const badMode = await kid.evaluate(() => fetch('api/ox', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ changes: [{ t: 'mode', book: 'sbg-algebra', mode: 'photo' }] }),
  }).then((r) => r.status));
  assert.equal(badMode, 400);
  await kid.click('.ox-back');
  await kid.click('.ox-mode button:has-text("내 답 넣어 채점")');
  await kid.click('.ox-row:has-text("삼각함수")');
  await kid.waitForSelector('.ox-pad');
  step('책마다 채점 방식: ○✕만 찍기 ↔ 내 답 넣어 채점 (부모님은 보기만)');

  // 41. 드릴 제로 1: 할 일 'Ch.3' → 그 단원 채점 화면 바로
  importAnswers(null, { book: 'drillzero1-stats', units: { c3: { 1: { start: 1, answers: '① 2 ③' } } } });
  await kid.click('.tab[data-view=plan]');
  await kid.click('text=날짜 골라서 고치기');
  await kid.fill('#planArea input[type=date]', '2027-01-06');
  await kid.dispatchEvent('#planArea input[type=date]', 'change');
  await kid.waitForSelector('text=1월 6일 (수) 할 일');
  await kid.click('text=+ 항목 추가');
  await kid.fill('.edit-row >> nth=-1 >> input >> nth=0', '수학');
  await kid.fill('.edit-row >> nth=-1 >> input >> nth=1', '드릴제로1 Ch.3');
  await kid.click('text=이 날짜 변경 담기');
  await kid.click('text=승인 요청 보내기');
  await mom.click('.tab[data-view=plan]');
  await mom.waitForSelector('.req.pending');
  await mom.click('.req.pending button.good');
  await mom.click('text=한 번 더 누르면 승인');
  await mom.waitForFunction(() => !document.querySelector('.req.pending'));
  await kid.click('.tab[data-view=day]');
  await kid.click('#goToday');
  await kid.waitForFunction(() => document.querySelectorAll('.ox-taskbtn').length === 2);
  const dz = '.task:has-text("드릴제로1") .ox-taskbtn';
  await kid.waitForFunction(() => [...document.querySelectorAll('.task')].find((t) => t.textContent.includes('드릴제로1'))?.querySelector('.ox-taskbtn')?.textContent === '채점하기 ›', null, { timeout: 5000 });
  await shot(kid, '18-kid-task-grade');
  await kid.click(dz);
  await kid.waitForSelector('.ox-pad');
  assert.equal(await kid.textContent('.ox-h1'), 'Ch.3 확률의 계산');
  assert.equal(await kid.locator('.ox-cell').count(), 3);          // 정답 넣을 때 문제 수도 같이 들어감
  await kid.click('.ox-key[aria-label="1번"]');                    // 1번 ① 맞음
  await kid.waitForSelector('.ox-save.ok');
  assert.match(await kid.getAttribute('.ox-cell[data-num="1"]', 'class'), /r-O/);
  step('드릴 제로 1: 할 일 "Ch.3"에서 채점하기 → 그 단원 채점 화면 바로');

  // 42. 탭 기호, 아이패드 화면 (세로: 사이드바, 가로: 더 넓게)
  assert.equal(await kid.locator('.tab .tab-ic').count(), 4);
  const tabBox = await kid.locator('.tab[data-view=day]').boundingBox();
  const icBox = await kid.locator('.tab[data-view=day] .tab-ic').boundingBox();
  const lblBox = await kid.locator('.tab[data-view=day] .tab-label').boundingBox();
  assert.ok(icBox.x < lblBox.x && Math.abs((icBox.y + icBox.height / 2) - (lblBox.y + lblBox.height / 2)) < 4); // 폰: 기호가 글자 앞에
  assert.ok(tabBox.y > 700);                                                       // 폰: 아래 탭
  assert.equal(await kid.isVisible('.side-brand'), false);
  for (const [name, vp] of [['19-ipad', { width: 820, height: 1180 }], ['20-ipad-landscape', { width: 1180, height: 820 }]]) {
    const pad = await phone(vp);
    await pad.evaluate((t) => localStorage.setItem('studycheck.token', t), await kid.evaluate(() => localStorage.getItem('studycheck.token')));
    await pad.reload();
    await pad.waitForSelector('#loading', { state: 'hidden' });
    assert.equal(await pad.isVisible('.side-brand'), true);
    const nav = await pad.locator('.tabs').boundingBox();
    const main = await pad.locator('main').boundingBox();
    assert.ok(nav.x === 0 && nav.height >= vp.height - 1 && nav.width < 300);      // 왼쪽 사이드바
    assert.ok(main.x >= nav.width);                                                  // 본문은 사이드바 오른쪽
    const t1 = await pad.locator('.tab[data-view=day]').boundingBox();
    const t2 = await pad.locator('.tab[data-view=history]').boundingBox();
    assert.ok(t2.y > t1.y && Math.abs(t2.x - t1.x) < 2);                           // 메뉴가 세로로
    await shot(pad, `${name}-day`);
    await pad.click('.tab[data-view=ox]');
    await pad.click('.ox-chip:has-text("수분감")');
    await pad.click('.ox-seg button:has-text("대수")');
    await pad.click('.ox-row:has-text("삼각함수")');
    await pad.waitForSelector('.ox-pad');
    const dock = await pad.locator('.ox-dock').boundingBox();
    assert.ok(dock.x > nav.width);                                                   // 입력판이 사이드바를 가리지 않음
    await shot(pad, `${name}-ox`);
    await pad.context().close();
  }
  step('탭 기호(폰: 글자 앞), 아이패드: 왼쪽 사이드바·넓은 본문');

  // 43. 다크 모드: 완전 검정 배경, 아이콘은 검은 바탕 + 흰 마크
  const kidToken = await kid.evaluate(() => localStorage.getItem('studycheck.token'));
  for (const [name, vp] of [['21-dark-phone', { width: 390, height: 844 }], ['22-dark-ipad', { width: 820, height: 1180 }]]) {
    const dk = await phone(vp, 'dark');
    await dk.evaluate((t) => localStorage.setItem('studycheck.token', t), kidToken);
    await dk.reload();
    await dk.waitForSelector('#loading', { state: 'hidden' });
    const look = await dk.evaluate(() => ({
      bg: getComputedStyle(document.body).backgroundColor,
      touch: document.getElementById('touchIcon').getAttribute('href'),
      manifest: document.getElementById('manifestLink').getAttribute('href'),
      logo: getComputedStyle(document.querySelector('.side-logo')).color,
    }));
    assert.equal(look.bg, 'rgb(0, 0, 0)');
    assert.equal(look.touch, 'icons/apple-touch-icon-dark.png');
    assert.equal(look.manifest, 'manifest-dark.webmanifest');
    if (vp.width >= 768) assert.equal(look.logo, 'rgb(242, 244, 246)'); // 사이드바 로고: 바탕 없이 흰 마크
    await shot(dk, name);
    await dk.context().close();
  }
  const lightIcon = await kid.evaluate(() => document.getElementById('touchIcon').getAttribute('href'));
  assert.equal(lightIcon, 'icons/apple-touch-icon.png');
  step('다크 모드: 검정 배경, 홈 화면 아이콘은 검은 바탕 (라이트는 흰 바탕)');

  // 44. 공부 달력: 계획 탭에서 날짜별 할 일 보기 → 할 일 화면으로
  await kid.click('.tab[data-view=plan]');
  await kid.waitForSelector('.cal[data-cal=plan]');
  assert.match(await kid.textContent('.cal[data-cal=plan] .cal-title'), /2027년 1월/);
  assert.match(await kid.getAttribute('.cal[data-cal=plan] .cal-cell[data-date="2027-01-06"]', 'class'), /today/);
  assert.match(await kid.getAttribute('.cal[data-cal=plan] .cal-cell[data-date="2027-01-06"]', 'class'), /sel/);
  assert.match(await kid.textContent('.cal[data-cal=plan] .cal-day'), /드릴제로1 Ch\.3/);      // 오늘 할 일
  assert.ok(await kid.locator('.cal[data-cal=plan] .cal-cell[data-date="2027-01-04"] .cal-mark').count() === 1); // 다 한 날 ✓
  assert.equal(await kid.locator('.cal[data-cal=plan] .cal-cell[data-date="2027-01-03"]').evaluate((e) => e.tagName), 'SPAN'); // 진도표 밖
  await kid.click('.cal[data-cal=plan] .cal-cell[data-date="2027-01-05"]');
  await kid.waitForSelector('.cal[data-cal=plan] .cal-cell[data-date="2027-01-05"].sel');
  assert.match(await kid.textContent('.cal[data-cal=plan] .cal-day-head'), /1월 5일/);
  const legend = await kid.locator('.cal[data-cal=plan] .cal-legend span').allTextContents();
  assert.ok(legend.includes('수학'));
  await kid.locator('.cal[data-cal=plan]').scrollIntoViewIfNeeded();
  await shot(kid, '23-calendar');
  await kid.click('.cal[data-cal=plan] .cal-go');
  await kid.waitForSelector('#view-day:not([hidden])');
  assert.match(await kid.textContent('#dayLabel'), /1월 5일/);
  for (const [name, vp] of [['24-calendar-ipad', { width: 1180, height: 820 }]]) {
    const pad = await phone(vp);
    await pad.click('.tab[data-view=plan]');
    await pad.waitForSelector('.cal[data-cal=plan]');
    assert.match(await pad.textContent('.cal[data-cal=plan] .cal-cell[data-date="2027-01-06"] .cal-lines'), /수분감 대수/); // 넓으면 할 일 글자도
    await pad.locator('.cal[data-cal=plan]').scrollIntoViewIfNeeded();
    await shot(pad, name);
    await pad.context().close();
  }
  step('공부 달력: 날짜별 할 일·다 한 날 표시, 누르면 할 일 화면으로, 아이패드는 칸에 할 일 글자');

  // 45. ★: 틀린 문제에 답을 다시 넣어 맞히면 ★ (다시 볼 문제에도), 표시 막대는 5개
  await kid.click('.tab[data-view=ox]');
  await kid.click('.ox-back').catch(() => {});
  await kid.click('.ox-chip:has-text("드릴 제로 1")');
  await kid.click('.ox-row:has-text("Ch.3")');
  await kid.waitForSelector('.ox-pad');
  // 깜빡임 방지: 답을 넣어도 화면을 통째로 새로 만들지 않고, 입력판 높이도 그대로
  await kid.evaluate(() => { const d = document.querySelector('.ox-dock'); d.__same = 1; window.__dockTop = d.getBoundingClientRect().top; });
  await kid.click('.ox-cell[data-num="2"]');
  await kid.click('.ox-keys.n .ox-key:text-is("5")');
  assert.ok(await kid.evaluate(() => document.querySelector('.ox-dock').__same === 1 && document.querySelector('.ox-dock').getBoundingClientRect().top === window.__dockTop), '숫자를 누르면 입력판이 새로 만들어지거나 움직여요');
  await kid.click('.ox-key.ok');                                  // 2번: 5 → ✕ (정답 2)
  await kid.waitForFunction(() => document.querySelector('.ox-cell[data-num="2"]').className.includes('r-X'));
  await kid.click('.ox-cell[data-num="2"]');
  await kid.click('.ox-keys.n .ox-key:text-is("2")');
  await kid.click('.ox-key.ok');                                  // 다시 2 → ★
  await kid.waitForFunction(() => document.querySelector('.ox-cell[data-num="2"]').className.includes('r-S'));
  assert.equal(await kid.textContent('.ox-cell[data-num="2"] .mk'), '★');
  await kid.waitForSelector('.ox-save.ok');
  assert.ok(await kid.evaluate(() => document.querySelector('.ox-dock').__same === 1), '저장하고 나서 화면을 통째로 다시 만들었어요');
  await kid.click('.ox-seg.dock button:has-text("표시 찍기")');
  assert.deepEqual(await kid.locator('.ox-brush').allTextContents(), ['✕틀림', '△반만', '★다시 맞힘', '○맞음', '⌫지우기']);
  await shot(kid, '25-star');
  await kid.click('.ox-back');
  await kid.click('.ox-row:has-text("다시 볼 문제")');
  await kid.waitForSelector('.ox-rv:has-text("문제 · 2번")');
  assert.match(await kid.textContent('.ox-rv:has-text("문제 · 2번") .ox-hist'), /★/);
  step('★: 틀렸다가 답을 다시 넣어 맞히면 ★, 다시 볼 문제에도 올라옴 (누르고 저장해도 화면이 깜빡이지 않음)');

  // 46. 문제별 코멘트: 학생만 남기고, 여러 개 쌓이고, 다시 볼 문제·부모님 화면에서도 보임
  await kid.click('.ox-back');
  await kid.click('.ox-row:has-text("Ch.3")');
  await kid.waitForSelector('.ox-pad');
  await kid.click('.ox-cell[data-num="3"]');
  await kid.click('.ox-key[aria-label="2번"]');                    // 3번 ② → ✕ (정답 ③)
  await kid.waitForFunction(() => document.querySelector('.ox-cell[data-num="3"]').className.includes('r-X'));
  await kid.click('.ox-seg.dock button:has-text("코멘트")');      // 방금 채점한 3번이 골라져 있음
  await kid.waitForSelector('.ox-notepanel .ox-pad-head:has-text("3번 코멘트")');
  await kid.fill('.ox-note-in', '  경우 나누기 빠뜨림  ');
  await kid.click('.ox-note-form .ox-btn');
  await kid.waitForSelector('.ox-notepanel .ox-nt-t:text-is("경우 나누기 빠뜨림")');
  await kid.fill('.ox-note-in', '다음엔 표 그려서 세기');
  await kid.click('.ox-note-form .ox-btn');
  await kid.waitForFunction(() => document.querySelectorAll('.ox-notepanel .ox-nt').length === 2);
  assert.equal(await kid.inputValue('.ox-note-in'), '');
  assert.equal(await kid.locator('.ox-cell[data-num="3"] .ox-has-note').count(), 1);
  assert.match(await kid.getAttribute('.ox-cell[data-num="3"]', 'aria-label'), /코멘트 2개/);
  await kid.click('.ox-cell[data-num="2"]');                      // 다른 문제를 누르면 그 문제 코멘트
  await kid.waitForSelector('.ox-notepanel .ox-pad-head:has-text("2번 코멘트")');
  assert.equal(await kid.locator('.ox-notepanel .ox-nt').count(), 0);
  assert.match(await kid.getAttribute('.ox-cell[data-num="2"]', 'class'), /r-S/); // 코멘트 모드에서 눌러도 표시는 그대로
  await kid.click('.ox-cell[data-num="3"]');
  await kid.waitForSelector('.ox-save.ok');
  await shot(kid, '26-note-panel');
  // 지우기 → 되돌리기
  await kid.click('.ox-notepanel .ox-nt:has-text("다음엔") .ox-nt-del');
  await kid.waitForFunction(() => document.querySelectorAll('.ox-notepanel .ox-nt').length === 1);
  await kid.click('.toast-act');
  await kid.waitForFunction(() => document.querySelectorAll('.ox-notepanel .ox-nt').length === 2);
  await kid.waitForSelector('.ox-save.ok');
  // 다시 볼 문제에 코멘트가 같이, 거기서도 남길 수 있음
  await kid.click('.ox-back');
  await kid.click('.ox-row:has-text("다시 볼 문제")');
  const rv1 = kid.locator('.ox-rv').filter({ hasText: '문제 · 3번' });
  await rv1.locator('.ox-nt-t:text-is("경우 나누기 빠뜨림")').waitFor();
  await rv1.locator('.ox-note-add').click();
  await rv1.locator('.ox-note-in').fill('다시 풀 때 시간 재기');
  await rv1.locator('.ox-note-form .ox-btn').click();
  await rv1.locator('.ox-nt-t:text-is("다시 풀 때 시간 재기")').waitFor();
  await kid.waitForSelector('.ox-save.ok');
  await shot(kid, '27-note-review');
  // 새로고침해도 남아 있음
  await kid.reload();
  await kid.waitForSelector('#loading', { state: 'hidden' });
  await kid.click('.tab[data-view=ox]');
  await kid.click('.ox-chip:has-text("드릴 제로 1")');
  await kid.click('.ox-row:has-text("다시 볼 문제")');
  await kid.locator('.ox-rv').filter({ hasText: '문제 · 3번' }).locator('.ox-nt').nth(2).waitFor();
  // 부모님: 보기만 (다시 볼 문제와 단원 화면 아래)
  await mom.click('.tab[data-view=ox]');
  await mom.click('.ox-back').catch(() => {});
  await mom.click('.ox-chip:has-text("드릴 제로 1")');
  await mom.click('.ox-row:has-text("Ch.3")');
  await mom.waitForSelector('.ox-stepnotes .ox-nt-t:text-is("경우 나누기 빠뜨림")', { timeout: 5000 });
  assert.equal(await mom.locator('.ox-nt-del, .ox-note-in, .ox-dock').count(), 0);
  await shot(mom, '28-note-parent');
  // 로그인 안 한 사람에게는 코멘트를 안 보내고, 학생 계정이 아니면 못 남김
  const anon = await (await fetch(`${BASE}api/state`)).json();
  assert.deepEqual(anon.ox.notes, []);
  const momNote = await mom.evaluate(() => fetch('api/ox', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${localStorage.getItem('studycheck.token')}` },
    body: JSON.stringify({ changes: [{ t: 'note', id: 'momnote01', book: 'drillzero1-stats', unit: 'c3', step: 1, num: 3, text: 'x', date: '2027-01-06' }] }),
  }).then((r) => r.status));
  assert.equal(momNote, 403);
  const anonNote = await fetch(`${BASE}api/ox`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ changes: [{ t: 'note', id: 'anonnote01', book: 'drillzero1-stats', unit: 'c3', step: 1, num: 3, text: 'x', date: '2027-01-06' }] }) });
  assert.equal(anonNote.status, 403);
  step('문제별 코멘트: 학생이 여러 개 남기고 지우기·되돌리기, 다시 볼 문제에도 보이고, 부모님은 보기만, 로그인 안 하면 안 보임');

  // 47. 소수 정답 (24.75): 입력판에 소수점 키, 정수 4자리·소수 2자리까지, 소수점은 한 번만
  importAnswers(null, { book: 'drillzero1-stats', units: { c4: { 1: { start: 1, answers: '24.75 7' } } } });
  await kid.reload();
  await kid.waitForSelector('#loading', { state: 'hidden' });
  await kid.click('.tab[data-view=ox]');
  await kid.click('.ox-chip:has-text("드릴 제로 1")');
  await kid.click('.ox-row:has-text("Ch.4")');
  await kid.waitForSelector('.ox-keys.n');
  const dot = '.ox-keys.n .ox-key[aria-label="소수점"]';
  const okBtn = '.ox-key.ok';
  await kid.click(dot);                                             // 숫자 없이는 소수점이 안 들어감
  assert.equal(await kid.locator('.ox-pad-buf .ph').count(), 1);
  for (const d of ['2', '4']) await kid.click(`.ox-keys.n .ox-key:text-is("${d}")`);
  await kid.click(dot);
  await kid.click(dot);                                             // 두 번째 소수점은 무시
  assert.equal((await kid.textContent('.ox-pad-buf')).trim(), '24.');
  assert.equal(await kid.locator(okBtn).isDisabled(), true);        // 소수점 뒤가 비면 아직 못 보냄
  for (const d of ['7', '5', '9']) await kid.click(`.ox-keys.n .ox-key:text-is("${d}")`);
  assert.equal((await kid.textContent('.ox-pad-buf')).trim(), '24.75'); // 세 번째 소수 자리는 무시
  await shot(kid, '29-decimal-pad');
  await kid.click(okBtn);
  await kid.waitForFunction(() => document.querySelector('.ox-cell[data-num="1"]').className.includes('r-O'));
  step('소수 정답: 24.75 입력 → 맞음 (소수점 키, 자릿수 제한)');

  // 48. 문제 타이머(전체 화면): 터치로 멈춤, 두 번 터치로 시간 더 받기(한 번), 밀어서 다음 문제, 시간이 다 되면 △ 찍고 넘어가기
  importAnswers(null, { book: 'drillzero1-stats', units: { c5: { 1: { start: 1, answers: '① ② ③ ④' } } } });
  const openCh5 = async () => {
    await kid.reload();
    await kid.waitForSelector('#loading', { state: 'hidden' });
    await kid.click('.tab[data-view=ox]');
    await kid.click('.ox-chip:has-text("드릴 제로 1")');
    await kid.click('.ox-row:has-text("Ch.5")');
    await kid.waitForSelector('.ox-keys.c');
  };
  await openCh5();
  const base = new Date(NOW).getTime();
  const at = (min) => kid.clock.setFixedTime(new Date(base + min * 60000));
  const timeLeft = () => kid.textContent('.ox-timer-t');
  const timerNo = () => kid.textContent('.tm-no >> nth=0');
  const cellCls = (n) => kid.getAttribute(`.ox-cell[data-num="${n}"]`, 'class');
  const tap = async () => { await kid.waitForTimeout(400); await kid.mouse.click(195, 420); };
  const doubleTap = async () => { await kid.waitForTimeout(400); await kid.mouse.dblclick(195, 420); };
  const swipe = async (dir) => {                                     // 1: 왼쪽으로 밀기(다음), -1: 오른쪽으로 밀기(앞)
    await kid.mouse.move(195 + dir * 90, 420);
    await kid.mouse.down();
    await kid.mouse.move(195 - dir * 90, 425, { steps: 4 });
    await kid.mouse.up();
  };
  assert.deepEqual(await times(), ['10', '5', '5']);
  await kid.selectOption('.ox-timer-limit', '5');
  await kid.click('.ox-timer-btn.go');
  await kid.waitForSelector('.tm');
  assert.equal(await timeLeft(), '5:00');
  assert.equal(await kid.textContent('.tm-where >> nth=0'), '드릴 제로 1 Ch.5'); // 왼쪽 위: 로고 · 번호 · 어디 문제인지
  await shot(kid, '30-timer');
  await at(2);
  await kid.waitForFunction(() => document.querySelector('.ox-timer-t').textContent === '3:00');
  await kid.mouse.move(300, 420);                                    // 손가락을 따라 다음 화면이 옆에 붙어 온다
  await kid.mouse.down();
  await kid.mouse.move(150, 422, { steps: 5 });
  assert.equal(await kid.evaluate(() => Math.round(document.querySelector('.tm > .tm-stage').getBoundingClientRect().left)), -150);
  assert.equal(await kid.evaluate(() => Math.round(document.querySelector('.tm-ghost').getBoundingClientRect().left)), 240);
  assert.equal(await kid.textContent('.tm-ghost .tm-no'), '2번');
  await kid.mouse.move(270, 422, { steps: 5 });                      // 되돌려 놓으면 그대로
  await kid.mouse.up();
  await kid.waitForSelector('.tm-ghost', { state: 'detached' });
  assert.equal(await timerNo(), '1번');
  assert.equal(await timeLeft(), '3:00');
  assert.equal(await kid.locator('.tm.paused').count(), 0);
  await swipe(1);                                                    // 다음 번호: 새로 재고, 돌아오면 이어서
  assert.equal(await timerNo(), '2번');
  assert.equal(await timeLeft(), '5:00');
  await swipe(-1);
  assert.equal(await timerNo(), '1번');
  assert.equal(await timeLeft(), '3:00');
  assert.equal(await kid.locator('.tm-pill').count(), 0);            // 재는 중에는 버튼이 없다
  await tap();
  await kid.waitForSelector('.tm.paused .tm-pill:has-text("끄기")');
  await at(4);
  await tap();
  assert.equal(await kid.locator('.tm-pill').count(), 0);
  assert.equal(await timeLeft(), '3:00');                                // 멈춘 동안은 안 셈
  await at(8);
  await kid.waitForSelector('.tm.over');
  assert.equal(await timeLeft(), '0:00');                            // 넘긴 시간은 안 보여 준다
  await shot(kid, '31-timer-over');
  await kid.click('.tm-pill:text-is("+5분")');
  assert.equal(await timeLeft(), '5:00');
  await openCh5();                                                   // 새로고침해도 이어서
  assert.equal(await timerNo(), '1번');
  assert.equal(await timeLeft(), '5:00');
  await at(14);
  await kid.waitForSelector('.tm.over');
  assert.equal(await kid.locator('.tm-pill').count(), 1);            // 더 받기는 한 번만
  await kid.click('.tm-pill:text-is("△ 넘어가기")');
  assert.match(await cellCls(1), /r-T/);
  assert.match(await cellCls(2), /sel/);
  assert.equal(await timerNo(), '2번');
  assert.equal(await timeLeft(), '5:00');
  step('문제 타이머: 터치로 멈춤, 밀어서 다음·앞 문제, 번호별로 이어 재기, 시간 끝 → +5분(한 번) / △ 넘어가기, 새로고침 유지');

  // 49. 두 번 터치로 시간 더 받기, 묶어서 답 넣기(정오는 안 보여 줌), 끄기
  await doubleTap();
  assert.equal(await timeLeft(), '10:00');
  assert.equal(await kid.locator('.tm.paused').count(), 0);          // 첫 터치가 멈춘 건 되돌린다
  await doubleTap();
  assert.equal(await timeLeft(), '10:00');                           // 문제마다 한 번만
  await swipe(1);
  assert.equal(await timerNo(), '3번');
  assert.match(await cellCls(2), /r-none/);                          // 답은 아직
  await swipe(1);
  assert.equal(await timerNo(), '4번');
  await swipe(1);                                                    // 마지막 문제: 묶어서 답 넣기 (△로 넘긴 1번은 빠짐)
  await kid.waitForSelector('.tm-ask');
  assert.deepEqual(await kid.locator('.tm-chip').allTextContents(), ['2', '3', '4']);
  await kid.waitForTimeout(400);
  await shot(kid, '32-timer-answers');
  await kid.click('.tm-ask .ox-key[aria-label="2번"]');
  assert.match(await cellCls(2), /r-none/);                          // 다 넣을 때까지 채점하지 않는다
  await kid.click('.tm-ask .ox-key[aria-label="1번"]');
  assert.equal(await kid.locator('.tm .mk, .tm .r-X, .tm .r-O').count(), 0);
  await kid.click('.tm-ask .ox-key[aria-label="4번"]');
  await kid.waitForSelector('.tm', { state: 'hidden' });             // 다음 문제가 없으면 저절로 꺼짐
  assert.match(await cellCls(2), /r-O/);
  assert.match(await cellCls(3), /r-X/);
  assert.match(await cellCls(4), /r-O/);
  await kid.click('.ox-cell[data-num="2"]');                         // 이미 기록한 문제는 넘어가도 기록 그대로
  await kid.click('.ox-timer-btn.go');
  await at(20);
  await kid.click('.tm-pill:text-is("넘어가기")');
  assert.match(await cellCls(2), /r-O/);
  await swipe(1);                                                    // 끄기: 풀고 답을 안 넣은 문제부터 묻는다
  await tap();
  await kid.waitForTimeout(400);
  await kid.click('.tm-pill:text-is("끄기")');
  assert.equal(await kid.textContent('.tm-ask-no'), '3번');
  await kid.click('.tm-later');
  await kid.waitForSelector('.tm', { state: 'hidden' });
  assert.match(await cellCls(3), /r-X/);
  await kid.click('.ox-seg.dock button:has-text("표시 찍기")');
  await kid.click('.ox-cell[data-num="4"]');
  await kid.click('.ox-timer-btn.go');
  await swipe(1);
  await kid.click('.tm-ask .ox-brush.b-S');                          // 표시 찍기에서는 답 대신 표시
  await kid.waitForSelector('.tm', { state: 'hidden' });
  assert.match(await cellCls(4), /r-S/);
  await kid.waitForSelector('.ox-save.ok');
  await kid.click('.ox-back');
  await kid.click('.ox-row:has-text("다시 볼 문제")');
  await kid.waitForSelector('.ox-section:has-text("Ch.5")');
  step('문제 타이머: 두 번 터치로 시간 더 받기, 묶어서 답 넣기, 끄기, 표시 찍기');

  // 50. STEP 1은 한 문제마다 답을 넣고, 정오는 안 보여 주고 바로 다음 문제로
  await kid.click('.ox-back');
  await kid.click('.ox-chip:has-text("수분감")');
  await kid.click('.ox-seg button:has-text("대수")');
  await kid.click('.ox-row:has-text("삼각함수")');
  await kid.waitForSelector('.ox-step[data-step="1"]');
  const s1 = (n) => kid.getAttribute(`.ox-step[data-step="1"] .ox-cell[data-num="${n}"]`, 'class');
  await kid.click('.ox-step[data-step="1"] .ox-cell[data-num="3"]');
  assert.deepEqual(await times(), ['5', '3', '1']);                  // STEP마다 처음 시간이 다르다
  await kid.selectOption('.ox-timer-extra', '10');
  await kid.click('.ox-step[data-step="2"] .ox-cell[data-num="1"]');
  assert.deepEqual(await times(), ['10', '5', '5']);
  await kid.selectOption('.ox-timer-limit', '20');
  await kid.click('.ox-step[data-step="1"] .ox-cell[data-num="3"]');
  assert.deepEqual(await times(), ['5', '10', '1']);                 // 바꾼 시간은 그 STEP에만
  await kid.click('.ox-timer-btn.go');
  assert.equal(await kid.textContent('.tm-where >> nth=0'), '수분감 대수 삼각함수 STEP 1');
  await doubleTap();
  assert.equal(await timeLeft(), '15:00');                           // 더 받는 시간은 고른 만큼
  await swipe(1);
  await kid.waitForSelector('.tm-ask');
  assert.equal(await kid.textContent('.tm-ask-no'), '3번');
  await kid.waitForTimeout(400);
  await swipe(-1);                                                   // 잘못 밀었으면 되돌아가서 이어서 잰다
  await kid.waitForSelector('.tm-ask', { state: 'detached' });
  assert.equal(await timerNo(), '3번');
  assert.equal(await timeLeft(), '15:00');
  await swipe(1);
  await kid.click('.tm-ask .ox-key[aria-label="2번"]');              // 정답은 ①
  await kid.waitForSelector('.tm-ask', { state: 'detached' });
  assert.equal(await timerNo(), '4번');
  assert.equal(await kid.locator('.tm .mk').count(), 0);
  assert.match(await s1(3), /r-X/);
  await swipe(1);
  await kid.click('.tm-ask .ox-key:text-is("8")');                  // 위에서 정답을 8로 고쳐 뒀다
  await kid.click('.tm-ask .ox-key.ok');
  assert.equal(await timerNo(), '5번');
  assert.match(await s1(4), /r-[OS]/);
  await tap();
  await kid.waitForTimeout(400);
  await kid.click('.tm-pill:text-is("끄기")');
  await kid.waitForSelector('.tm', { state: 'hidden' });
  await kid.waitForSelector('.ox-save.ok');
  await kid.reload();                                                // 바꾼 시간은 다음에도 그대로, 다른 책에는 안 섞인다
  await kid.waitForSelector('#loading', { state: 'hidden' });
  await kid.click('.tab[data-view=ox]');
  await kid.click('.ox-chip:has-text("수분감")');
  await kid.click('.ox-seg button:has-text("대수")');
  await kid.click('.ox-row:has-text("삼각함수")');
  await kid.click('.ox-step[data-step="2"] .ox-cell[data-num="1"]');
  assert.deepEqual(await times(), ['20', '5', '5']);
  await kid.click('.ox-timer-btn.go');
  assert.equal(await timeLeft(), '20:00');
  await tap();
  await kid.waitForTimeout(400);
  await kid.selectOption('.tm-limit', '15');                         // 타이머 안에서 바꿔도 남는다
  await kid.click('.tm-pill:text-is("끄기")');
  await kid.waitForSelector('.tm', { state: 'hidden' });
  assert.deepEqual(await times(), ['15', '5', '5']);
  await kid.selectOption('.ox-timer-every', '1');                    // STEP 2도 한 문제마다로 바꾸면 밀 때마다 답 화면
  await kid.click('.ox-timer-btn.go');
  await swipe(1);
  assert.equal(await kid.textContent('.tm-ask-no'), '1번');
  assert.equal(await kid.locator('.tm-chip').count(), 0);
  await kid.click('.tm-later');
  await kid.waitForSelector('.tm-ask', { state: 'detached' });
  await tap();
  await kid.waitForTimeout(400);
  await kid.click('.tm-pill:text-is("끄기")');
  await kid.waitForSelector('.tm', { state: 'hidden' });
  await kid.click('.ox-back');
  await kid.click('.ox-chip:has-text("드릴 제로 1")');
  await kid.click('.ox-row:has-text("Ch.5")');
  assert.deepEqual(await times(), ['5', '5', '5']);
  step('문제 타이머: 한 문제마다 답 넣기, 되돌아가기, 시간·답 기준은 책·STEP마다 따로 기억');

  console.log('\nE2E 모두 통과');
} finally {
  await browser.close();
  server.kill();
  rmSync(persist, { recursive: true, force: true });
  rmSync(ansDir, { recursive: true, force: true });
}
