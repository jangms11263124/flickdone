/** Tab으로 갈 수 있는 요소 (꺼진 것 · 숨은 입력 빼고) */
const FOCUSABLE = [
  'a[href]',
  'button:not(:disabled)',
  'input:not(:disabled):not([type="hidden"])',
  'select:not(:disabled)',
  'textarea:not(:disabled)',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

/**
 * 포커스를 잃었다: 아무 데도 없거나(body), 자리(anchor)를 감싼 틀에 있다.
 * 누른 버튼이 사라지면 브라우저는 body로, 대화상자(Radix FocusScope)는 대화상자 틀로 포커스를 옮긴다
 */
function focusLost(doc: Document, anchor: Element) {
  const active = doc.activeElement;
  return !active || active.contains(anchor);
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
 * 기다리는 동안 고객이 다른 곳으로 포커스를 옮기면 바로 그만두고, 나중에 포커스가 body로 돌아와도 다시 옮기지 않는다.
 * 자리를 감싼 틀(대화상자)로 저절로 옮겨진 포커스는 잃은 것으로 본다. 자리가 없어져도 그만둔다 (docs/ui-rules.md 10.2)
 */
export function refocusWithin(
  anchor: Element,
  after: Element | null = null,
  timeoutMs = 10_000,
) {
  const doc = anchor.ownerDocument;
  const view = doc.defaultView;
  if (!view) return;
  let done = false;
  const observer = new view.MutationObserver(() => {
    if (settle()) stop();
  });
  const timer = view.setTimeout(stop, timeoutMs);
  // 자리를 감싼 틀(대화상자 · body)로 옮겨진 것은 저절로 일어난 일이라 두고, 그 밖으로 옮기면 고객이 옮긴 것이다
  const onFocusIn = (event: FocusEvent) => {
    const target = event.target;
    if (target instanceof Element && target.contains(anchor)) return;
    stop();
  };
  doc.addEventListener('focusin', onFocusIn, true);
  const frame = view.requestAnimationFrame(() => {
    if (!done && settle()) stop();
  });
  observer.observe(anchor, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['disabled', 'hidden', 'class', 'tabindex'],
  });

  // 끝났으면 true: 옮겼거나, 옮길 필요가 없어졌다
  function settle() {
    return (
      !anchor.isConnected ||
      !focusLost(doc, anchor) ||
      focusFirstIn(anchor, after)
    );
  }
  function stop() {
    if (done) return;
    done = true;
    observer.disconnect();
    view?.clearTimeout(timer);
    view?.cancelAnimationFrame(frame);
    doc.removeEventListener('focusin', onFocusIn, true);
  }
}

/**
 * 대화상자(Radix)가 닫힐 때의 포커스를 처리 결과 안내로 옮긴다. `DialogContent`의 `onCloseAutoFocus` 안에서 부른다:
 * `onCloseAutoFocus={(event) => focusOutcomeOnClose(event, outcomeRef.current)}`
 * (ref는 콜백 안에서 읽는다. 렌더 중에 ref를 넘기면 react-hooks/refs가 막는다)
 * 처리에 성공하면 대화상자를 연 버튼이 사라지는 일이 많아 기본 동작(연 버튼으로 돌려주기)은 포커스를 body로 잃는다.
 * 결과 안내(`role="status"`, `tabIndex={-1}`)가 있으면 거기로 옮겨 지금 어디인지 읽히게 하고,
 * 없으면(그냥 취소) 건드리지 않아 기본 동작대로 연 버튼으로 돌아간다 (docs/ui-rules.md 10.2)
 */
export function focusOutcomeOnClose(event: Event, outcome: HTMLElement | null) {
  if (!outcome) return;
  event.preventDefault();
  outcome.focus();
}
