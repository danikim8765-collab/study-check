// 문제 타이머의 전체 화면 그림: 가운데 시간, 민트 물(남은 시간), 켜질 때 첨벙, 끝날 때 빨간 물.
// 옆으로 밀면 책장처럼 손가락을 따라 다음 화면(다음·앞 문제, 답 넣는 화면)이 붙어서 넘어온다.
// 시간 계산과 기록은 ox-ui.js가 맡고, 여기는 받은 상태를 그리고 손짓(한 번·두 번 터치, 밀기)만 알려 준다.

import { morph } from './morph.js';

const DROP = 0.26;       // 물방울이 떨어지는 시간(초)
const SPLASH = 1.7;      // 첨벙이 다 가라앉는 시간
const RISE = 1.9;        // 빨간 물이 화면을 덮는 시간
const DOUBLE = 320;      // 이 안에 다시 누르면 두 번 터치(ms)
const SWIPE = 60;        // 이만큼 밀어야 넘어간다(px)
const EASE = 'cubic-bezier(.2, .8, .25, 1)';

const clock = () => Number(document.timeline.currentTime ?? performance.now()) / 1000;
const spring = (t, f, d) => (t <= 0 ? 0 : 1 - Math.exp(-d * t) * Math.cos(f * 2 * Math.PI * t));

/** on: { tap(), double(), swipe(dir), peek(dir) }  dir 1 = 다음, -1 = 앞. peek: 그쪽으로 밀면 나올 화면 (없으면 null) */
export function createTimerView(h, on) {
  const logo = () => { // 사이드바의 공부 체크 마크와 같은 것
    const el = document.querySelector('.side-logo').cloneNode(true);
    el.setAttribute('class', 'tm-logo');
    el.setAttribute('aria-hidden', 'true');
    return el;
  };
  const face = (white, live = !white) => {
    const no = h('b', { class: 'tm-no' });
    const where = h('span', { class: 'tm-where' });
    const top = h('div', { class: 'tm-top' }, logo(), no, where);
    const t = live ? h('div', { class: 'tm-t ox-timer-t', role: 'timer' }) : h('div', { class: 'tm-t' });
    const el = h('div', { class: `tm-face${white ? ' white' : ''}` }, top, t);
    if (white) el.setAttribute('aria-hidden', 'true');
    return { el, no, where, t };
  };
  const mint = h('div', { class: 'tm-mint' });
  const canvas = h('canvas', { class: 'tm-fx' });
  const dark = face(false);
  const white = face(true); // 빨간 물에 잠긴 부분만 흰 글자로
  const tapBtn = h('button', { type: 'button', class: 'tm-tap', onclick: (e) => { if (e.detail === 0) on.tap(); } }); // 키보드·화면 읽기용
  const prevBtn = h('button', { type: 'button', class: 'tm-sr', onclick: () => on.swipe(-1) }, '앞 문제');
  const nextBtn = h('button', { type: 'button', class: 'tm-sr', onclick: () => on.swipe(1) }, '다 풀었어요');
  const acts = h('div', { class: 'tm-acts' });
  const stage = h('div', { class: 'tm-stage' }, mint, canvas, dark.el, white.el, acts);
  const pageWhere = h('span', { class: 'tm-where' });
  const sheet = h('div', { class: 'tm-sheet' });
  const pageTop = (where) => h('div', { class: 'tm-top' }, logo(), where);
  const page = h('div', { class: 'tm-page' }, pageTop(pageWhere), sheet);
  page.hidden = true;
  const root = h('div', { class: 'tm', role: 'dialog', 'aria-label': '문제 타이머' },
    stage, tapBtn, prevBtn, nextBtn, page);
  root.hidden = true;
  document.body.append(root);

  const g = canvas.getContext('2d');
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  let fx = null;          // 지금 도는 효과 { kind: 'splash' | 'flood', at, last, drops }
  let state = {};
  let W = 0;
  let H = 0;

  // ---------- 물 ----------

  function resize() {
    const d = Math.min(window.devicePixelRatio || 1, 2);
    W = root.clientWidth;
    H = root.clientHeight;
    canvas.width = Math.round(W * d);
    canvas.height = Math.round(H * d);
    g.setTransform(d, 0, 0, d, 0, 0);
  }
  const color = (name) => getComputedStyle(root).getPropertyValue(name).trim();

  function water(yAt, fill) {
    g.fillStyle = fill;
    g.beginPath();
    g.moveTo(0, H + 9);
    for (let x = 0; x <= W + 8; x += 8) g.lineTo(x, yAt(x));
    g.lineTo(W + 8, H + 9);
    g.fill();
  }
  function dots(list, fill) {
    g.fillStyle = fill;
    for (const d of list) { g.beginPath(); g.arc(d.x, d.y, d.r, 0, 7); g.fill(); }
  }
  function fall(dt) {
    for (const d of fx.drops) { d.vy += 1500 * dt; d.x += d.vx * dt; d.y += d.vy * dt; }
    fx.drops = fx.drops.filter((d) => d.y < H + 30);
  }

  /** 켜질 때: 물방울이 떨어지고, 물이 튀어 오르면서 숫자가 떠오른다 */
  function splash(t, dt) {
    const c = color('--tm-mint');
    if (t < DROP) {
      const q = t / DROP;
      dark.t.style.opacity = '0';
      g.fillStyle = c;
      g.beginPath();
      g.ellipse(W / 2, -60 + (H + 40) * q * q, 24, 36, 0, 0, 7);
      g.fill();
      return true;
    }
    const s = t - DROP;
    if (!fx.hit) {
      fx.hit = true;
      fx.drops = Array.from({ length: 26 }, () => ({
        x: W / 2, y: H * 0.92, vx: (Math.random() - 0.5) * W * 1.1, vy: -H * (0.85 + Math.random() * 1.1), r: 4 + Math.random() * 13,
      }));
    }
    fall(dt);
    const lv = spring(s, 1.35, 3.6) * (state.ratio ?? 1);
    const a = Math.min(95, H * 0.11) * Math.exp(-3.2 * s);
    const y = (k) => (x) => H * (1 - lv) - a * (Math.sin((x / W) * 7 + s * 9 + k) + 0.6 * Math.sin((x / W) * 13 - s * 12 + k * 2));
    water(y(1.4), color('--tm-mint2'));
    water(y(0), c);
    dots(fx.drops, c);
    const n = spring(s - 0.06, 1.2, 3.8);
    dark.t.style.opacity = '';
    dark.t.style.transform = `translateY(${(1 - n) * 75}vh) rotate(${4 * Math.exp(-3 * s) * Math.sin(s * 11)}deg)`;
    return t < SPLASH;
  }

  /** 끝날 때: 빨간 물이 울컥울컥 솟아서 화면을 덮는다 */
  function flood(t, dt) {
    const q = Math.min(1, t / RISE);
    const lv = -0.2 + 1.5 * (q * 0.75 + q * q * 0.25 + 0.055 * Math.sin(q * Math.PI * 5) * (1 - q));
    const a = Math.min(H, 900) * 0.084;
    const wide = Math.max(W, 700);
    const y = (k) => (x) => {
      const u = x / wide;
      const p = t * 4.2 + k * 1.7;
      return H * (1 - lv) - k * a * 0.55 - a * (1.25 * Math.sin(u * 5.2 + p * 1.5) + 0.8 * Math.sin(u * 9.7 - p * 2.3 + k)
        + 0.9 * (0.6 - Math.abs(Math.sin(u * 6.1 - p * 1.25))) + 0.28 * Math.sin(u * 23 + p * 4.1));
    };
    const front = y(0);
    for (let i = 0; i < 2; i++) {
      if (Math.random() < dt * 42) {
        const x = Math.random() * W;
        fx.drops.push({ x, y: front(x), vx: (Math.random() - 0.5) * 260, vy: -(260 + Math.random() * 520), r: 3 + Math.random() * 10 });
      }
    }
    fall(dt);
    const red = color('--tm-red');
    water(y(1), color('--tm-red2'));
    dots(fx.drops, red);
    water(front, red);
    let path = `M0 ${H + 9}`;
    for (let x = 0; x <= W + 12; x += 12) path += `L${x} ${front(x).toFixed(1)}`;
    white.el.style.clipPath = `path("${path}L${W + 12} ${H + 9}Z")`;
    return q < 1;
  }

  function frame() {
    if (!fx) return;
    const t = clock() - fx.at;
    if (t < 0) { requestAnimationFrame(frame); return; }
    const dt = Math.min(0.05, Math.max(0, t - fx.last));
    fx.last = t;
    g.clearRect(0, 0, W, H);
    if ((fx.kind === 'splash' ? splash : flood)(t, dt)) requestAnimationFrame(frame);
    else settle();
  }
  /** 효과를 끝내고 멈춘 모양으로 */
  function settle() {
    fx = null;
    g.clearRect(0, 0, W, H);
    dark.t.style.opacity = '';
    dark.t.style.transform = '';
    white.el.style.clipPath = '';
    root.classList.remove('splash', 'flood');
    root.classList.toggle('red', !!state.over);
  }
  function play(kind, wait = 0) {
    settle();
    if (still.matches) return;
    resize();
    root.classList.remove('red');
    root.classList.add(kind);
    if (kind === 'splash') dark.t.style.opacity = '0'; // 물이 튈 때까지 숫자는 안 보인다
    fx = { kind, at: clock() + wait, last: 0, drops: [] };
    requestAnimationFrame(frame);
  }

  // ---------- 화면 넘기기 ----------

  const x = (px) => `translateX(${px}px)`;
  const layer = () => (state.asking ? page : stage); // 지금 보이는 화면
  let drag = null;        // 미는 중 { x, at, dx, dir, peek }
  let endSlide = () => {}; // 넘어가던 화면을 바로 끝낸다

  /** 지금 화면을 그대로 떠서, 다음 화면을 그리는 동안 옆으로 비켜나게 한다 */
  function snapshot() {
    const el = layer().cloneNode(true);
    el.style.transform = '';
    el.querySelectorAll('.ox-timer-t').forEach((t) => { t.classList.remove('ox-timer-t'); t.removeAttribute('role'); });
    const cv = el.querySelector('canvas');
    if (cv && fx && canvas.width) cv.getContext('2d').drawImage(canvas, 0, 0);
    const ghost = h('div', { class: `tm-ghost ${[...root.classList].filter((c) => c !== 'tm' && c !== 'asking').join(' ')}`, 'aria-hidden': 'true' }, el);
    ghost.inert = true;
    return ghost;
  }

  /** out은 비켜나고 into가 그 옆에 붙어서 들어온다. from: 손가락이 이미 밀어 둔 만큼. 걸리는 시간(초)을 돌려준다 */
  function slide(out, into, dir, from, done) {
    const w = root.clientWidth;
    const duration = still.matches ? 1 : 160 + 200 * (1 - Math.min(1, Math.abs(from) / w));
    const opt = { duration, easing: EASE };
    const a = out.animate([{ transform: x(from) }, { transform: x(-dir * w) }], { ...opt, fill: 'forwards' });
    const b = into.animate([{ transform: x(from + dir * w) }, { transform: x(0) }], opt);
    endSlide = () => { endSlide = () => {}; a.cancel(); b.cancel(); done(); };
    a.onfinish = endSlide;
    return duration / 1000;
  }

  /** 밀면 나올 화면을 옆에 붙인다 */
  function openPeek(dir) {
    drag.dir = dir;
    drag.peek?.remove();
    const p = on.peek(dir);
    if (!p) { drag.peek = null; return; }
    const f = p.sheet ? null : face(false, false);
    if (f) {
      put(f.no, `${p.num}번`);
      put(f.where, p.where);
      put(f.t, p.fresh ? '' : p.text); // 처음 푸는 문제는 빈 화면으로 들어와서 첨벙
    }
    const level = h('div', { class: 'tm-mint' });
    level.style.transform = `translateY(${p.fresh ? 100 : (1 - p.ratio) * 100}%)`;
    drag.peek = h('div', { class: `tm-ghost${p.over ? ' over red' : ''}`, 'aria-hidden': 'true' },
      f ? h('div', { class: 'tm-stage' }, level, f.el) : h('div', { class: 'tm-page' }, pageTop(h('span', { class: 'tm-where' }, p.where)), h('div', { class: 'tm-sheet' }, p.sheet)));
    drag.peek.inert = true;
    root.append(drag.peek);
  }
  function moveDrag(px) {
    const dir = px < 0 ? 1 : -1;
    if (dir !== drag.dir) openPeek(dir);
    drag.dx = drag.peek ? px : px * 0.22; // 더 넘길 화면이 없으면 뻑뻑하게
    layer().style.transform = x(drag.dx);
    if (drag.peek) drag.peek.style.transform = x(drag.dx + dir * root.clientWidth);
  }
  function dropDrag(go) {
    const { dir, dx, peek } = drag;
    layer().style.transform = '';
    if (go && peek) {
      peek.remove();
      on.swipe(dir); // 이 안에서 show가 불려 dx부터 이어서 넘긴다
      drag = null;
      return;
    }
    drag = null;
    const cur = layer();
    if (peek) slide(peek, cur, -dir, dx + dir * root.clientWidth, () => peek.remove());
    else cur.animate([{ transform: x(dx) }, { transform: x(0) }], { duration: 200, easing: EASE });
  }

  // ---------- 손짓 ----------

  let down = null;
  let dragged = false;
  let lastTap = -1e9;
  root.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary) return;
    dragged = false;
    down = e.target.closest('.tm-acts') ? null : { x: e.clientX, y: e.clientY, id: e.pointerId };
  });
  root.addEventListener('pointermove', (e) => {
    if (!down || e.pointerId !== down.id) return;
    const dx = e.clientX - down.x;
    const dy = e.clientY - down.y;
    if (!drag) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 12) return;
      if (Math.abs(dy) > Math.abs(dx)) { down = null; return; }
      endSlide();
      dragged = true;
      drag = { dx: 0, dir: 0, peek: null, trail: [] };
      try { root.setPointerCapture(e.pointerId); } catch { /* 손가락이 이미 떨어졌다 */ }
    }
    drag.trail = [...drag.trail.filter((t) => e.timeStamp - t.at < 90), { at: e.timeStamp, x: e.clientX }];
    moveDrag(dx);
  });
  // 밀다가 놓은 자리에 있던 버튼은 눌리지 않게
  root.addEventListener('click', (e) => { if (dragged && e.detail) { e.stopPropagation(); e.preventDefault(); } }, true);
  root.addEventListener('pointercancel', () => { down = null; if (drag) dropDrag(false); });
  root.addEventListener('pointerup', (e) => {
    if (!down || e.pointerId !== down.id) return;
    const dx = e.clientX - down.x;
    const dy = e.clientY - down.y;
    down = null;
    if (drag) {
      lastTap = -1e9;
      const first = drag.trail[0];
      const speed = first && e.timeStamp > first.at ? (e.clientX - first.x) / (e.timeStamp - first.at) : 0; // 짧게 튕겨도 넘어가게
      const way = -drag.dir;
      dropDrag((Math.abs(dx) > SWIPE && speed * way > -0.3) || (Math.abs(dx) > 24 && speed * way > 0.25));
      return;
    }
    if (state.over || state.asking || Math.abs(dx) > 14 || Math.abs(dy) > 14) return;
    if (e.timeStamp - lastTap < DOUBLE) { lastTap = -1e9; on.double(); return; }
    lastTap = e.timeStamp;
    // 멈추면서 막 나온 버튼을 두 번째 터치가 누르지 않게
    acts.style.pointerEvents = 'none';
    setTimeout(() => { acts.style.pointerEvents = ''; }, DOUBLE + 60);
    on.tap();
  });
  window.addEventListener('resize', () => { if (fx) resize(); });

  // ---------- 그리기 ----------

  function put(el, text) { if (el.textContent !== text) el.textContent = text; }
  function tick(text, ratio) {
    state.ratio = ratio;
    put(dark.t, text);
    put(white.t, text);
    mint.style.transform = `translateY(${((1 - ratio) * 100).toFixed(3)}%)`;
  }

  /** s: { key, num, where, text, ratio, paused, over, asking, acts: [노드], sheet: 노드|null, dir: 넘기는 쪽, splash } */
  function show(s) {
    const was = root.hidden ? {} : state;
    const turn = was.key !== undefined && was.key !== s.key;
    if (turn) endSlide();
    const ghost = turn ? snapshot() : null;
    state = { ...s };
    root.hidden = false;
    document.body.classList.add('timing');
    for (const el of document.body.children) if (el !== root && /^(HEADER|MAIN|NAV)$/.test(el.tagName)) el.inert = true;
    root.classList.toggle('paused', !!s.paused);
    root.classList.toggle('asking', !!s.asking);
    root.classList.toggle('over', !!s.over);
    for (const f of [dark, white]) {
      put(f.no, `${s.num}번`);
      put(f.where, s.where);
    }
    tick(s.text, s.ratio);
    tapBtn.setAttribute('aria-label', s.paused ? '계속' : '멈춤');
    tapBtn.disabled = prevBtn.disabled = nextBtn.disabled = !!(s.over || s.asking);
    morph(acts, h('div', null, s.acts));
    page.hidden = !s.asking;
    stage.style.visibility = s.asking ? 'hidden' : '';
    if (s.asking) put(pageWhere, s.where);
    morph(sheet, h('div', null, s.sheet));
    let wait = 0;
    if (turn) {
      mint.style.transition = 'none'; // 앞 문제의 물 높이에서 움직여 오지 않게
      mint.getBoundingClientRect();
      requestAnimationFrame(() => { mint.style.transition = ''; });
      root.append(ghost);
      wait = slide(ghost, layer(), s.dir || 1, drag?.dx || 0, () => ghost.remove());
    }
    if (s.splash) play('splash', wait);
    else if (s.over && !was.over) { if (was.key === s.key) play('flood'); else settle(); }
    else if (!s.over && (was.over || (fx && was.key !== s.key))) settle();
    if (was.key === undefined) tapBtn.focus({ preventScroll: true });
  }

  function hide() {
    if (root.hidden) return;
    state = {};
    settle();
    endSlide();
    drag?.peek?.remove();
    drag = down = null;
    stage.style.transform = page.style.transform = '';
    page.hidden = true;
    sheet.textContent = '';
    root.hidden = true;
    document.body.classList.remove('timing');
    for (const el of document.body.children) if (el !== root) el.inert = false;
  }

  return { show, hide, tick, get visible() { return !root.hidden; } };
}
