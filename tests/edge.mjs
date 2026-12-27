// 특정 상황에서만 나던 버그가 다시 생기지 않는지 확인 (npm run test:e2e). 깨끗한 로컬 DB에서만 돈다.
// 상황마다 다른 단원을 써서 한꺼번에 돌린다. 이름을 주면 그것만: node tests/edge.mjs height reload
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
const PORT = 8789;
const BASE = `http://127.0.0.1:${PORT}/`;
const tmp = mkdtempSync(path.join(os.tmpdir(), 'studycheck-edge-'));
const db = path.join(tmp, 'db');
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false' };
const wrangler = path.join(ROOT, 'node_modules/.bin/wrangler');
const putAnswers = (units) => {
  const f = path.join(tmp, 'answers.json');
  writeFileSync(f, JSON.stringify({ book: 'sbg-algebra', units }));
  execFileSync(process.execPath, [path.join(ROOT, 'tools/answers.mjs'), '--apply', 'local', '--persist-to', db, f], { cwd: ROOT, env, stdio: 'ignore' });
};
const STEP2 = '② 100 ④ 3 ⑤';
execFileSync(wrangler, ['d1', 'execute', 'study-check', '--local', '--persist-to', db, '--file', 'schema.sql'], { cwd: ROOT, env, stdio: 'ignore' });
putAnswers(Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`a${String(i + 1).padStart(2, '0')}`, { 1: { answers: '③ 12 ① 7 ⑤ ② 100 ④ 24.75 ①' }, 2: { answers: STEP2 } }])));
const server = spawn(wrangler, ['pages', 'dev', '--port', String(PORT), '--persist-to', db], { cwd: ROOT, env, stdio: 'ignore', detached: true });
const stop = () => { try { process.kill(-server.pid); } catch { /* 이미 꺼짐 */ } };

const post = (p, body, token) => fetch(`${BASE}api/${p}`, { method: 'POST', headers: token ? { authorization: `Bearer ${token}` } : {}, body: JSON.stringify(body) });
let kid; let mom; let browser;
const state = async () => (await fetch(`${BASE}api/state`, { headers: { authorization: `Bearer ${kid}` } })).json();
/** 저장된 기록: { '구분-번호': '결과/내 답/날짜' } */
const marks = async (unit) => Object.fromEntries((await state()).ox.marks.filter((m) => m[1] === unit).map((m) => [`${m[2]}-${m[3]}${m[4] ? `#${m[4]}` : ''}`, `${m[5]}/${m[8] ?? ''}/${m[6]}`]));
const res = async (unit) => Object.fromEntries(Object.entries(await marks(unit)).map(([k, v]) => [k, v.split('/').slice(0, 2).join('')]));
const mark = (unit, step, num, r, extra = {}) => ({ t: 'mark', book: 'sbg-algebra', unit, step, num, round: 0, res: r, date: '2026-12-01', ...extra });

async function open({ clock = null, h = 844, before = null } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: h }, locale: 'ko-KR', timezoneId: 'Asia/Seoul', hasTouch: true });
  await ctx.addInitScript(([t, q]) => { if (!sessionStorage.i) { sessionStorage.i = 1; localStorage.setItem('studycheck.token', t); if (q) localStorage.setItem('studycheck.oxQueue', q); } }, [kid, before]);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { page.crashed = e; });
  if (clock) await page.clock.install({ time: clock });
  await load(page, `${BASE}?poll=3000`);
  return page;
}
async function load(page, url = null) {
  if (url) await page.goto(url); else await page.reload();
  await page.waitForSelector('#loading', { state: 'hidden' });
}
async function unit(page, n) {
  await page.click('.tab[data-view=ox]');
  await page.click(`.ox-row:has-text("주제${n} ")`);
}
const cell = (page, step, n) => page.click(`.ox-step[data-step="${step}"] .ox-cell[data-num="${n}"]`);
const choice = (page, n, box = '.ox-pad') => page.click(`${box} .ox-key[aria-label="${n}번"]`);
const type = async (page, text, box = '.ox-pad') => { for (const c of text) await page.click(`${box} .ox-keys.n .ox-key:text-is("${c}")`); await page.click(`${box} .ox-key.ok`); };
const saved = (page) => page.waitForSelector('.ox-save.ok', { timeout: 15000 });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function swipe(page) {
  await page.mouse.move(320, 300);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) { await page.mouse.move(320 - i * 30, 300); await wait(12); }
  await page.mouse.up();
  await wait(450);
}
const online = (page) => page.evaluate(() => { window.dispatchEvent(new Event('online')); });
const kstDay = (t) => new Date(t + 9 * 3600e3).toISOString().slice(0, 10);

const cases = {
  async height() { // 객관식 ↔ 단답형으로 바뀌어도 입력판이 움직이지 않는다 (단원 화면, 타이머)
    const p = await open();
    await unit(p, 1);
    const box = () => p.evaluate(() => { const r = document.querySelector('.ox-dock').getBoundingClientRect(); return [Math.round(r.top), Math.round(r.height)]; });
    const first = await box();
    await choice(p, 3); assert.deepEqual(await box(), first, '객관식 → 단답형');
    await type(p, '12'); assert.deepEqual(await box(), first, '단답형 → 객관식');
    await choice(p, 5); await saved(p); assert.deepEqual(await box(), first, '저장 뒤');
    assert.deepEqual(await res('a01'), { '1-1': 'O3', '1-2': 'O12', '1-3': 'X5' });
    await p.selectOption('.ox-timer-every', '5');
    await p.click('.ox-timer-btn.go');
    await wait(300);
    for (let i = 0; i < 5; i++) await swipe(p);
    const pad = () => p.evaluate(() => Math.round(document.querySelector('.tm-page .tm-ask-pad').getBoundingClientRect().height));
    await p.click('.tm-chip[aria-label^="4번"]'); const n = await pad();
    await p.click('.tm-chip[aria-label^="5번"]'); assert.equal(await pad(), n, '타이머의 객관식·단답형 판');
  },
  async layout() { // 아이패드에서도 객관식·단답형 판 높이가 같고, 작은 폰에서 넘치지 않고, 고른 책이 화면 안에 보인다
    const p = await open();
    await unit(p, 2);
    const dock = () => p.evaluate(() => { const r = document.querySelector('.ox-dock').getBoundingClientRect(); return [Math.round(r.top), Math.round(r.height)]; });
    for (const [width, height] of [[1180, 820], [820, 1180], [320, 568]]) {
      await p.setViewportSize({ width, height });
      await cell(p, 1, 1); await p.waitForSelector('.ox-pad .ox-keys.c'); const c = await dock();
      await cell(p, 1, 2); await p.waitForSelector('.ox-pad .ox-keys.n'); assert.deepEqual(await dock(), c, `${width}px 객관식·단답형 판`);
    }
    await p.click('.ox-seg.dock button:has-text("코멘트")');
    const out = () => p.evaluate(() => [...document.querySelectorAll('.ox-dock *')].filter((e) => e.getBoundingClientRect().right > innerWidth).map((e) => e.className));
    assert.deepEqual(await out(), [], '320px에서 코멘트 판이 화면 밖으로 넘친다');
    await p.click('.ox-back');
    await p.click('.ox-chip:has-text("드릴 제로 2")');
    await p.click('.ox-row:has-text("날짜별 기록")');
    const chip = await p.locator('.ox-chip.on').boundingBox();
    assert.ok(chip.x >= 0 && chip.x + chip.width <= 320, '고른 책이 화면 밖에 있다');
  },
  async quiet() { // 타이머에서 답을 넣고 넘어가면 숫자가 사라졌다 나오지 않는다
    const p = await open();
    await unit(p, 2);
    await p.click('.ox-timer-btn.go');
    await wait(2200);
    await swipe(p);
    await p.waitForSelector('.tm-ask');
    await choice(p, 3, '.tm-ask');
    const seen = await p.evaluate(async () => {
      let min = 1;
      const t = document.querySelector('.tm > .tm-stage .tm-t');
      for (const end = performance.now() + 900; performance.now() < end;) { min = Math.min(min, Number(getComputedStyle(t).opacity)); await new Promise(requestAnimationFrame); }
      return min;
    });
    assert.equal(seen, 1);
    assert.equal(await p.textContent('.tm-stage .tm-no'), '2번');
  },
  async reload() { // 표시 찍기로 타이머를 쓰다 새로고침해도 ○가 답으로 채점되지 않는다
    const p = await open();
    await unit(p, 3);
    await p.click('.ox-seg.dock button:has-text("표시 찍기")');
    await p.selectOption('.ox-timer-every', '5');
    await p.click('.ox-timer-btn.go');
    await wait(300);
    for (let i = 0; i < 5; i++) await swipe(p);
    await p.click('.tm-ask-pad .b-O'); await p.click('.tm-ask-pad .b-X');
    await load(p);
    await unit(p, 3);
    await p.waitForSelector('.tm-ask-pad .b-O');
    await p.click('.tm-later');
    await wait(1800);
    assert.deepEqual(await res('a03'), { '1-1': 'O', '1-2': 'X' });
  },
  async answersLate() { // 새로고침 직후 정답을 받기 전에는 표시 버튼을 내밀지 않는다
    const p = await open();
    await unit(p, 4);
    await p.click('.ox-timer-btn.go');
    await wait(300);
    await swipe(p);
    await p.waitForSelector('.tm-ask');
    await p.route('**/api/ox/answers', async (r) => { await wait(2500); await r.continue(); });
    await load(p);
    await unit(p, 4);
    assert.match(await p.textContent('.tm-ask-pad'), /정답을 불러오고/);
    await choice(p, 3, '.tm-ask');
    await wait(1500);
    assert.deepEqual(await res('a04'), { '1-1': 'O3' });
  },
  async otherUnit() { // 답 넣는 화면에서 새로고침하고 다른 단원을 열면, 앞 단원의 답을 거기에 받지 않는다
    const p = await open({ clock: new Date() });
    await unit(p, 5);
    await p.selectOption('.ox-timer-every', '5');
    await cell(p, 1, 9);
    await p.click('.ox-timer-btn.go');
    await p.clock.runFor(2500);
    await swipe(p);
    await p.clock.runFor(2500);
    await p.clock.fastForward(6 * 60000);
    await p.clock.runFor(4000);
    await p.click('.tm-pill.go');
    await p.clock.runFor(1500);
    await p.waitForSelector('.tm-ask');
    await wait(500);
    await load(p);
    await p.clock.runFor(1500);
    await unit(p, 6);
    await p.clock.runFor(800);
    assert.equal(await p.locator('.tm-ask').count(), 0);
    assert.deepEqual(await res('a06'), {});
    assert.deepEqual(await res('a05'), { '1-10': 'T' });
  },
  async doubleTap() { // 같은 자리를 두 번 눌러도 다음 문제에 안 들어간다. 다른 버튼을 바로 이어서 누르는 건 막지 않는다
    const p = await open();
    await unit(p, 7);
    await cell(p, 1, 5);
    const at = async (n) => { const b = await p.locator(`.ox-pad .ox-key[aria-label="${n}번"]`).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
    const five = await at(5); const two = await at(2);
    await p.touchscreen.tap(...five); await p.touchscreen.tap(...five); await p.touchscreen.tap(...two);
    await saved(p);
    assert.deepEqual(await res('a07'), { '1-5': 'O5', '1-6': 'O2' });
    await cell(p, 2, 4); // 단답형 3 → 5번은 객관식: 확인을 두 번 누름
    await p.click('.ox-pad .ox-keys.n .ox-key:text-is("3")');
    const ok = await p.locator('.ox-pad .ox-key.ok').boundingBox();
    for (let i = 0; i < 2; i++) await p.touchscreen.tap(ok.x + ok.width / 2, ok.y + ok.height / 2);
    await cell(p, 1, 3); // 키보드를 누르고 있어도 한 문제만
    await p.keyboard.down('1'); await p.keyboard.down('1'); await p.keyboard.down('1'); await p.keyboard.up('1');
    await p.focus('.ox-timer-limit'); await p.keyboard.press('3'); // 시간 고르는 칸에서 친 숫자는 답이 아니다
    await wait(900); await saved(p);
    assert.deepEqual(await res('a07'), { '1-3': 'O1', '1-5': 'O5', '1-6': 'O2', '2-4': 'O3' });
  },
  async review() { // 다시 볼 문제에서 두 번 눌러도 한 문제만
    await post('ox', { changes: [1, 2, 3].map((n) => mark('a08', 1, n, 'X')) });
    const p = await open();
    await p.click('.tab[data-view=ox]');
    await p.click('.ox-row:has-text("다시 볼 문제")');
    const b = await p.locator('.ox-section:has-text("주제8") + .ox-card .ox-rv .p-T').first().boundingBox();
    for (let i = 0; i < 2; i++) { await p.touchscreen.tap(b.x + 20, b.y + 20); await wait(100); }
    await saved(p);
    assert.deepEqual(await res('a08'), { '1-1': 'X', '1-2': 'X', '1-3': 'X', '1-1#1': 'T' });
  },
  async midnight() { // 푼 날로 '오늘'을 골라 둔 채 자정이 지나면 새 날짜로
    const today = kstDay(Date.now());
    const mid = Date.parse(`${today}T00:00:00+09:00`);
    const p = await open({ clock: new Date(mid - 120000) });
    await unit(p, 9);
    await p.evaluate((d) => { const e = document.querySelector('.ox-date input'); e.value = d; e.dispatchEvent(new Event('change', { bubbles: true })); }, kstDay(mid - 120000));
    await p.clock.runFor(1000);
    await p.clock.fastForward(130000);
    await p.clock.runFor(31000);
    await choice(p, 3);
    await p.clock.runFor(1500);
    await wait(500);
    assert.deepEqual(await marks('a09'), { '1-1': `O/3/${today}` });
  },
  async parentLogin() { // 저장 안 된 기록이 있을 때 부모님이 로그인해도 버리지 않고, 학생이 다시 로그인하면 저장
    const p = await open();
    await unit(p, 10);
    await p.route('**/api/ox', (r) => r.abort());
    await choice(p, 3);
    await wait(900);
    const login = (t) => p.evaluate((x) => localStorage.setItem('studycheck.token', x), t);
    const left = () => p.evaluate(() => JSON.parse(localStorage['studycheck.oxQueue']).length);
    await login(mom);
    await p.unroute('**/api/ox');
    await load(p);
    await wait(2500);
    assert.equal(await left(), 1);
    await login(kid);
    await load(p);
    await wait(2500);
    assert.equal(await left(), 0);
    assert.deepEqual(await res('a10'), { '1-1': 'O3' });
  },
  async twoTabs() { // 탭 두 개의 저장 안 된 기록이 서로를 덮지 않는다
    const a = await open();
    const b = await a.context().newPage();
    await load(b, `${BASE}?poll=3000`);
    await unit(a, 11); await unit(b, 11);
    await a.context().route('**/api/ox', (r) => r.abort());
    await cell(a, 2, 1); await choice(a, 2);
    await cell(b, 2, 3); await choice(b, 4);
    await wait(1000);
    assert.deepEqual(await a.evaluate(() => JSON.parse(localStorage['studycheck.oxQueue']).map((c) => c.num).sort()), [1, 3]);
    await b.close();
    await a.context().unroute('**/api/ox');
    await load(a);
    await wait(2500);
    assert.deepEqual(await res('a11'), { '2-1': 'O2', '2-3': 'O4' });
  },
  async lateMark() { // 끊겨 있던 폰의 옛 기록·지우기가 다른 기기에서 나중에 찍은 걸 덮지 않는다. 답은 지금 정답으로 다시 채점
    const put = (list, t = kid) => post('ox', { changes: list }, t);
    await put([mark('a12', 1, 1, 'O', { ans: '3' }), mark('a12', 1, 2, 'X')]);
    await put([mark('a12', 1, 1, 'X', { ans: '1', age: 600000 }), mark('a12', 1, 2, null, { age: 600000 }), mark('a12', 1, 4, 'O', { ans: '7', age: 600000 })]);
    assert.deepEqual(await res('a12'), { '1-1': 'O3', '1-2': 'X', '1-4': 'O7' });
    await put([mark('a12', 1, 1, 'X', { ans: '1', age: 2000 }), mark('a12', 1, 2, null)]); // 방금 고친 건 그대로 반영
    assert.deepEqual(await res('a12'), { '1-1': 'X1', '1-4': 'O7' });
    await put([mark('a12', 1, 3, 'O', { ans: '2', auto: true }), mark('a12', 1, 1, 'O', { ans: '3', auto: true }), mark('a12', 1, 5, 'X', { ans: '5', auto: true })]);
    assert.deepEqual(await res('a12'), { '1-1': 'S3', '1-3': 'X2', '1-4': 'O7', '1-5': 'O5' });
    await post('ox', { changes: [mark('a12', 1, 6, 'O', { ans: '1', auto: true })] }); // 로그인 안 했으면 서버가 정답과 견주지 않는다 (정답을 알아낼 수 없게)
    assert.equal((await res('a12'))['1-6'], 'O1');
  },
  async oldQueue() { // 예전 버전이 폰에 남겨 둔 저장 안 된 기록도 그대로 저장된다
    const p = await open({ before: JSON.stringify([{ ...mark('a02', 2, 5, 'O', { ans: '5' }), at: Date.now() }]) });
    await wait(2500);
    assert.equal((await res('a02'))['2-5'], 'O5');
    assert.equal(await p.evaluate(() => localStorage['studycheck.oxQueue']), '[]');
  },
  async hang() { // 답이 안 오는 요청이 하나 있어도 저장이 다시 이어진다
    const p = await open({ clock: new Date() });
    await unit(p, 8);
    let n = 0;
    await p.route('**/api/ox', async (r) => { if (++n > 1) await r.continue(); });
    await cell(p, 2, 3); await choice(p, 4);
    await p.clock.runFor(1500);
    await p.clock.fastForward(21000);
    await p.clock.runFor(1000); await wait(400);
    await p.clock.runFor(6000); await wait(800);
    assert.equal((await res('a08'))['2-3'], 'O4');
  },
  async serverDown() { // 서버 문제를 인터넷 문제라고 하지 않는다
    const p = await open();
    await p.route('**/api/state', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{}' }));
    await p.reload();
    await p.waitForFunction(() => /서버에 문제/.test(document.querySelector('#loading').textContent));
  },
};

let failed = 0;
try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${BASE}api/state`)).ok) break; } catch { /* 아직 */ }
    if (i > 120) throw new Error('wrangler 서버가 안 떠요');
    await wait(500);
  }
  kid = (await (await post('account/signup', { name: 'kid', role: 'student', password: 'secret123' })).json()).token;
  mom = (await (await post('account/signup', { name: 'mom', role: 'parent', password: 'secret123' })).json()).token;
  browser = await chromium.launch();
  const only = process.argv.slice(2);
  const jobs = Object.entries(cases).filter(([k]) => !only.length || only.includes(k));
  const work = async () => {
    for (let job; (job = jobs.shift());) {
      const [name, fn] = job;
      try { await fn(); console.log('✓', name); } catch (e) { failed++; console.log('✗', name, '\n', e.message); }
    }
  };
  await Promise.all(Array.from({ length: 4 }, work)); // 네 개씩
  // 정답을 고치면 (다시 세지 않고 기억해 둔 목록이 아니라) 새 정답이 바로 보인다
  const before = (await state()).ox.answersVersion;
  putAnswers({ a01: { 2: { answers: '② 100 ④ 3 ⑤ ①' } } });
  const after = (await state()).ox;
  assert.ok(after.answersVersion > before, '정답 바뀐 때');
  assert.equal(after.keyed.find((k) => k[1] === 'a01' && k[2] === 2)[3], 6);
  console.log('✓ answersVersion');
} catch (e) { failed++; console.log('✗', e); } finally {
  await browser?.close();
  stop();
  rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? `\n${failed}개 실패` : '\n특정 상황 테스트 모두 통과');
process.exit(failed ? 1 : 0);
