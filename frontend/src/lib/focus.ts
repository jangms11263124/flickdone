/** Tab으로 갈 수 있는 요소 (꺼진 것 · 숨은 입력 빼고) */
const FOCUSABLE = [
  'a[href]',
  'button:not(:disabled)',
  'input:not(:disabled):not([type="hidden"])',
  'select:not(:disabled)',
  'textarea:not(:disabled)',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

/** 포커스가 아무 데도 없다(body · 없음) */
function focusLost(doc: Document) {
  const active = doc.activeElement;
  return !active || active === doc.body;
}

/** before가 있으면 그 뒤(안은 빼고)에 오는 요소만 */
function comesAfter(element: Element, before: Element | null) {
  if (!before?.isConnected) return true;
  return (
    !before.contains(element) &&
    Boolean(
      before.compareDocumentPosition(element) &
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
  );
}

/** anchor 안에서 실제로 포커스를 받는 첫 요소로 옮긴다(숨은 칸은 건너뜀). 옮겼으면 true */
function focusFirstIn(anchor: Element, after: Element | null) {
  const doc = anchor.ownerDocument;
  for (const element of anchor.querySelectorAll<HTMLElement>(FOCUSABLE)) {
    if (!comesAfter(element, after)) continue;
    element.focus();
    if (doc.activeElement === element) return true;
  }
  return false;
}

/**
 * 누른 버튼이 사라져(다시 불러오기 · 빼기) 포커스를 잃었을 때, 그 버튼이 있던 자리(anchor) 안에
 * 먼저 생기는 누를 곳으로 포커스를 옮긴다. 다시 불러온 내용은 늦게 오므로 timeoutMs 동안 기다린다.
 * after(사라진 버튼보다 앞에 있던 이웃)를 주면 그 뒤에 생기는 곳만 고른다(위로 되돌아가지 않게).
 * 그사이 고객이 포커스를 옮겼거나 자리가 없어지면 그만둔다 (docs/ui-rules.md 10.2)
 */
export function refocusWithin(
  anchor: Element,
  after: Element | null = null,
  timeoutMs = 10_000,
) {
  const doc = anchor.ownerDocument;
  const view = doc.defaultView;
  if (!view) return;
  // 끝났으면 true: 옮겼거나, 옮길 필요가 없어졌다
  const settle = () =>
    !anchor.isConnected || !focusLost(doc) || focusFirstIn(anchor, after);

  view.requestAnimationFrame(() => {
    if (settle()) return;
    const observer = new view.MutationObserver(() => {
      if (settle()) stop();
    });
    const timer = view.setTimeout(stop, timeoutMs);
    function stop() {
      observer.disconnect();
      view?.clearTimeout(timer);
    }
    observer.observe(anchor, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['disabled', 'hidden', 'class', 'tabindex'],
    });
  });
}
