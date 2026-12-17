// 앱 아이콘 만들기: 라이트 = 흰 바탕 + 검은 체크박스, 다크 = 검은 바탕 + 흰 체크박스
//   node tools/make_icons.mjs  →  public/icons/ 와 manifest를 다시 만든다 (Playwright 필요)
import { writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'public');
const OUT = path.join(ROOT, 'icons');
const LIGHT = { bg: '#ffffff', fg: '#111418', edge: '#d5d8dc' };
const DARK = { bg: '#000000', fg: '#ffffff', edge: '#3a3a3c' };

const mark = (c) => `<rect class="m" x="262" y="262" width="500" height="500" rx="128" fill="none" stroke="${c}" stroke-width="64"/>
  <path class="m" d="M392 520 L478 606 L640 436" fill="none" stroke="${c}" stroke-width="72" stroke-linecap="round" stroke-linejoin="round"/>`;
// 홈 화면용: 꽉 찬 사각형 (모서리는 폰이 깎는다). 마크는 가운데 50%라 안드로이드가 둥글게 잘라도 안전
const full = (t) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><rect width="1024" height="1024" fill="${t.bg}"/>${mark(t.fg)}</svg>`;
// 브라우저 탭용: 둥근 모서리 + 테두리, 마크는 조금 크게
const tab = (t, extra = '') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">${extra}<rect class="b" x="16" y="16" width="992" height="992" rx="224" fill="${t.bg}" stroke="${t.edge}" stroke-width="32"/>
  <g transform="translate(512 512) scale(1.3) translate(-512 -512)">${mark(t.fg)}</g></svg>`;
// SVG 탭 아이콘 하나로 라이트·다크 둘 다 (다크 모드면 안에서 색이 바뀜)
const autoTab = tab(LIGHT, `<style>@media (prefers-color-scheme: dark){.b{fill:${DARK.bg};stroke:${DARK.edge}}.m{stroke:${DARK.fg}}}</style>`);

mkdirSync(OUT, { recursive: true });
writeFileSync(path.join(OUT, 'icon.svg'), `${full(LIGHT)}\n`);
writeFileSync(path.join(OUT, 'icon-dark.svg'), `${full(DARK)}\n`);
writeFileSync(path.join(OUT, 'favicon.svg'), `${autoTab}\n`);

const manifest = (dark) => ({
  name: '공부 체크',
  short_name: '공부 체크',
  lang: 'ko',
  start_url: './',
  scope: './',
  display: 'standalone',
  background_color: dark ? '#000000' : '#f2f4f6',
  theme_color: dark ? '#000000' : '#f2f4f6',
  icons: [
    { src: `icons/icon-192${dark ? '-dark' : ''}.png`, sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: `icons/icon-512${dark ? '-dark' : ''}.png`, sizes: '512x512', type: 'image/png', purpose: 'any' },
    { src: `icons/icon-512${dark ? '-dark' : ''}.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    { src: `icons/icon${dark ? '-dark' : ''}.svg`, sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
  ],
});
writeFileSync(path.join(ROOT, 'manifest.webmanifest'), `${JSON.stringify(manifest(false), null, 2)}\n`);
writeFileSync(path.join(ROOT, 'manifest-dark.webmanifest'), `${JSON.stringify(manifest(true), null, 2)}\n`);

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
const pngs = [];
for (const [sfx, t] of [['', LIGHT], ['-dark', DARK]]) {
  pngs.push([`apple-touch-icon${sfx}.png`, 180, full(t)], [`icon-192${sfx}.png`, 192, full(t)], [`icon-512${sfx}.png`, 512, full(t)], [`favicon-32${sfx}.png`, 32, tab(t)]);
}
for (const [name, size, svg] of pngs) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>html,body{margin:0;background:transparent}img{display:block;width:${size}px;height:${size}px}</style><img src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}">`);
  await page.locator('img').screenshot({ path: path.join(OUT, name), omitBackground: true });
  console.log(name);
}
await browser.close();
