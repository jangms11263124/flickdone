/** 읽던 곳으로 볼 글 · 누를 곳 · 적던 칸 (틀만 있는 div · section은 빼고) */
const READABLE =
  'h1, h2, h3, h4, p, li, dt, dd, label, button, a, input, textarea, select';

/** 다시 그리기 전에 기억해 둔 읽던 글과 그 글의 화면 위치(뷰포트 기준 위쪽 px) */
export type ReadingPosition = { element: Element; top: number };

/** 글을 적는 칸 (체크박스 · 라디오 · 버튼은 빼고) */
const TYPING =
  'textarea, select, input:not([type="checkbox"]):not([type="radio"])';

/** 글을 적던 칸이 container 안 · 화면 안에 있으면 그 칸 (05-3 배송 칸). 아니면 null */
function typingField(container: ParentNode): ReadingPosition | null {
  const active = document.activeElement;
  if (!active?.matches(TYPING) || !container.contains(active)) return null;
  const { top, height } = active.getBoundingClientRect();
  return height > 0 && top >= 0 && top < window.innerHeight
    ? { element: active, top }
    : null;
}

/**
 * 읽던 글을 찾는다. 글을 적던 칸이 화면에 있으면 그 칸.
 * 아니면 화면 위에서 1/3 높이의 가로줄(읽는 눈높이)에 걸친 글 가운데 가장 작은 것, 걸친 글이 없으면(카드 사이 틈) 그 줄 바로 아래 첫 글.
 * 여러 칸이 나란히 있으면(05 넓은 화면) 화면 가운데 칸만 본다.
 * 맨 위에 보이는 글을 잡지 않는 까닭: 화면 맨 위에 걸린 글이 길어지는 설명이면 그 아래에서 읽던 글이 밀린다
 */
export function readingPosition(container: ParentNode): ReadingPosition | null {
  const typing = typingField(container);
  if (typing) return typing;
  const x = window.innerWidth / 2;
  const line = window.innerHeight / 3;
  let crossing: { element: Element; top: number; height: number } | null = null;
  let below: ReadingPosition | null = null;
  for (const element of container.querySelectorAll(READABLE)) {
    const { top, bottom, left, right, height } =
      element.getBoundingClientRect();
    // 아래 고정 바(footer) 안의 글은 화면에 붙어 있어 기준이 되지 못한다
    if (height === 0 || left > x || right < x || element.closest('footer'))
      continue;
    if (top <= line && bottom > line) {
      if (!crossing || height <= crossing.height)
        crossing = { element, top, height };
    } else if (top > line && top < window.innerHeight && !below) {
      below = { element, top };
    }
  }
  return crossing ? { element: crossing.element, top: crossing.top } : below;
}

/**
 * 다시 그린 뒤 읽던 글을 기억한 화면 위치로 되돌린다(그 위의 내용이 길어지거나 짧아진 만큼 스크롤).
 * 서버 신호로 고객이 손대지 않은 글이 바뀌어도 읽던 곳이 밀리지 않게 한다(S15P31D110-297, 05 DFM 설명이 AI 문구로 바뀔 때).
 * 브라우저의 스크롤 고정(overflow-anchor)은 사파리에 없고, 크롬도 바뀌는 글 안을 기준으로 잡으면 그 아래 글이 밀린다.
 * 읽던 글이 사라졌으면(다른 화면으로 바뀜) 그대로 둔다
 */
export function restoreReadingPosition(position: ReadingPosition | null) {
  if (!position?.element.isConnected) return;
  const moved = position.element.getBoundingClientRect().top - position.top;
  if (Math.abs(moved) >= 1) window.scrollBy(0, moved);
}
