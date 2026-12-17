// 앱 아이콘 만들기: 흰 바탕 + 검은 체크박스
//   node tools/make_icons.mjs  →  public/icons/ 에 SVG·PNG를 다시 만든다 (Playwright 필요)
import { writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const OUT = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'public', 'icons');
const K = '#111418';
const mark = `<rect x="262" y="262" width="500" height="500" rx="128" fill="none" stroke="${K}" stroke-width="64"/>
  <path d="M392 520 L478 606 L640 436" fill="none" stroke="${K}" stroke-width="72" stroke-linecap="round" stroke-linejoin="round"/>`;
// 홈 화면용: 꽉 찬 사각형 (모서리는 폰이 깎는다). 마크는 가운데 50%라 안드로이드가 둥글게 잘라도 안전
const full = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><rect width="1024" height="1024" fill="#fff"/>${mark}</svg>`;
// 브라우저 탭용: 둥근 모서리 + 연한 테두리 (어두운 탭에서도 모양이 보이게), 마크는 조금 크게
const tab = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><rect x="16" y="16" width="992" height="992" rx="224" fill="#fff" stroke="#d5d8dc" stroke-width="32"/>
  <g transform="translate(512 512) scale(1.3) translate(-512 -512)">${mark}</g></svg>`;

mkdirSync(OUT, { recursive: true });
writeFileSync(path.join(OUT, 'icon.svg'), `${full}\n`);
writeFileSync(path.join(OUT, 'favicon.svg'), `${tab}\n`);

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
for (const [name, size, svg] of [
  ['apple-touch-icon.png', 180, full],
  ['icon-192.png', 192, full],
  ['icon-512.png', 512, full],
  ['favicon-32.png', 32, tab],
]) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>html,body{margin:0;background:transparent}img{display:block;width:${size}px;height:${size}px}</style><img src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}">`);
  await page.locator('img').screenshot({ path: path.join(OUT, name), omitBackground: true });
  console.log(name);
}
await browser.close();
