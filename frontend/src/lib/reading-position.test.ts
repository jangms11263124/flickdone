// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readingPosition, restoreReadingPosition } from './reading-position';

type Box = { top: number; height: number; left?: number; right?: number };

/** 화면 위치를 정해 둔 글. jsdom은 배치를 하지 않아 getBoundingClientRect를 바꿔 쓴다 */
function place(element: Element, box: () => Box) {
  vi.spyOn(element, 'getBoundingClientRect').mockImplementation(() => {
    const { top, height, left = 0, right = 375 } = box();
    return DOMRect.fromRect({
      x: left,
      y: top,
      width: right - left,
      height,
    });
  });
}

function add(parent: Element, tag: string, text: string, box: () => Box) {
  const element = document.createElement(tag);
  element.textContent = text;
  parent.append(element);
  place(element, box);
  return element;
}

beforeEach(() => {
  // 휴대폰 화면: 읽는 눈높이는 위에서 270px(812의 1/3)
  vi.stubGlobal('innerWidth', 375);
  vi.stubGlobal('innerHeight', 810);
});
afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('readingPosition', () => {
  it('눈높이 줄에 걸친 글 가운데 가장 작은 것을 읽던 글로 잡는다', () => {
    const list = document.createElement('ul');
    document.body.append(list);
    add(list, 'p', '맨 위 설명', () => ({ top: 10, height: 60 }));
    const row = add(list, 'li', '둘째 경고 줄', () => ({
      top: 250,
      height: 90,
    }));
    const name = add(row, 'p', '최소 벽 두께', () => ({
      top: 262,
      height: 20,
    }));

    expect(readingPosition(document.body)).toEqual({
      element: name,
      top: 262,
    });
  });

  it('줄에 걸친 글이 없으면(카드 사이 틈) 줄 바로 아래 첫 글', () => {
    add(document.body, 'p', '위', () => ({ top: 100, height: 40 }));
    const next = add(document.body, 'h2', '견적 금액', () => ({
      top: 300,
      height: 28,
    }));
    add(document.body, 'p', '아래', () => ({ top: 340, height: 20 }));

    expect(readingPosition(document.body)).toEqual({
      element: next,
      top: 300,
    });
  });

  it('여러 칸이 나란히 있으면 화면 가운데 칸만 본다', () => {
    vi.stubGlobal('innerWidth', 1280);
    add(document.body, 'p', '왼쪽 품목', () => ({
      top: 260,
      height: 30,
      left: 32,
      right: 256,
    }));
    const middle = add(document.body, 'p', '가운데 설명', () => ({
      top: 255,
      height: 40,
      left: 296,
      right: 904,
    }));

    expect(readingPosition(document.body)?.element).toBe(middle);
  });

  it('적던 입력 칸이 눈높이에 걸쳐 있으면 그 칸을 잡는다 (05-3 배송 칸)', () => {
    const field = add(document.body, 'input', '', () => ({
      top: 250,
      height: 48,
    }));
    expect(readingPosition(document.body)?.element).toBe(field);
  });

  it('글을 적던 칸이 화면에 있으면 눈높이와 상관없이 그 칸을 잡는다', () => {
    add(document.body, 'p', '눈높이의 경고 설명', () => ({
      top: 250,
      height: 40,
    }));
    const detail = add(document.body, 'input', '', () => ({
      top: 600,
      height: 48,
    }));
    (detail as HTMLInputElement).focus();
    expect(readingPosition(document.body)).toEqual({
      element: detail,
      top: 600,
    });

    // 체크박스에 포커스가 있으면 눈높이 글을 본다
    const box = add(document.body, 'input', '', () => ({
      top: 700,
      height: 16,
    }));
    (box as HTMLInputElement).type = 'checkbox';
    (box as HTMLInputElement).focus();
    expect(readingPosition(document.body)?.top).toBe(250);
  });

  it('아래 고정 바(footer) 안의 글은 잡지 않는다', () => {
    const footer = document.createElement('footer');
    document.body.append(footer);
    add(footer, 'p', '주문하기를 누르면', () => ({ top: 700, height: 20 }));
    expect(readingPosition(document.body)).toBeNull();
  });

  it('화면 안에 글이 없으면 null', () => {
    add(document.body, 'p', '숨은 글', () => ({ top: 300, height: 0 }));
    add(document.body, 'p', '화면 아래', () => ({ top: 900, height: 20 }));
    expect(readingPosition(document.body)).toBeNull();
  });
});

describe('restoreReadingPosition', () => {
  it('위 내용이 길어져 밀린 만큼 스크롤해 읽던 글을 같은 화면 위치에 둔다', () => {
    const scrollBy = vi.fn();
    vi.stubGlobal('scrollBy', scrollBy);
    let top = 265;
    const heading = add(document.body, 'h2', '견적 금액', () => ({
      top,
      height: 28,
    }));
    const position = readingPosition(document.body);

    top = 399; // 위 검사 카드가 134px 길어졌다
    restoreReadingPosition(position);

    expect(position?.element).toBe(heading);
    expect(scrollBy).toHaveBeenCalledWith(0, 134);
  });

  it('밀리지 않았거나 읽던 글이 사라졌으면 스크롤하지 않는다', () => {
    const scrollBy = vi.fn();
    vi.stubGlobal('scrollBy', scrollBy);
    const heading = add(document.body, 'h2', '견적 금액', () => ({
      top: 265,
      height: 28,
    }));
    const position = readingPosition(document.body);

    restoreReadingPosition(position);
    heading.remove();
    restoreReadingPosition(position);
    restoreReadingPosition(null);

    expect(scrollBy).not.toHaveBeenCalled();
  });
});
