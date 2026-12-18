// 화면을 통째로 갈아끼우지 않고, 새로 그린 것과 다른 부분만 고친다.
// (아이폰에서 누를 때마다 화면 전체를 새로 만들면 깜빡여 보여서)

/** h()가 붙이는 이벤트: 핸들러는 el.__on에 두고, 리스너는 이 함수 하나만 */
export function onProxy(e) {
  const fn = this.__on && this.__on[e.type];
  return fn ? fn.call(this, e) : undefined;
}

const same = (a, b) => a.nodeType === b.nodeType && a.nodeName === b.nodeName;

function patch(a, b) {
  if (a.nodeType !== 1) {
    if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue;
    return;
  }
  for (const { name } of [...a.attributes]) if (!b.hasAttribute(name)) a.removeAttribute(name);
  for (const { name, value } of b.attributes) if (a.getAttribute(name) !== value) a.setAttribute(name, value);
  if (a.__on || b.__on) {
    for (const type of Object.keys(b.__on || {})) a.addEventListener(type, onProxy);
    a.__on = b.__on || null;
  }
  morph(a, b);
  if (a.nodeName === 'INPUT' || a.nodeName === 'TEXTAREA' || a.nodeName === 'SELECT') {
    if (a !== document.activeElement && a.value !== b.value) a.value = b.value;
    if (a.checked !== b.checked) a.checked = b.checked;
  }
}

/** target의 자식들을 from의 자식들과 똑같이 맞춘다 (from은 쓰고 버리는 것) */
export function morph(target, from) {
  const kids = [...from.childNodes];
  kids.forEach((b, i) => {
    const a = target.childNodes[i];
    if (!a) target.appendChild(b);
    else if (same(a, b)) patch(a, b);
    else target.replaceChild(b, a);
  });
  while (target.childNodes.length > kids.length) target.lastChild.remove();
}
