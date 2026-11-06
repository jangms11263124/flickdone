// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { refocusWithin } from './focus';

const frame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
// MutationObserver는 마이크로태스크에서 부른다
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  document.body.innerHTML = '';
});

describe('refocusWithin', () => {
  it('포커스를 잃었으면 자리 안의 첫 누를 곳으로 옮긴다', async () => {
    document.body.innerHTML =
      '<div id="anchor"><button disabled>꺼짐</button><button>다음</button></div>';
    refocusWithin(document.getElementById('anchor')!);
    await frame();

    expect(document.activeElement?.textContent).toBe('다음');
  });

  it('누를 곳이 늦게 생기면 생길 때 옮긴다', async () => {
    document.body.innerHTML = '<div id="anchor"><p>불러오는 중</p></div>';
    const anchor = document.getElementById('anchor')!;
    refocusWithin(anchor);
    await frame();
    expect(document.activeElement).toBe(document.body);

    const button = document.createElement('button');
    button.textContent = '재질';
    anchor.append(button);
    await tick();

    expect(document.activeElement).toBe(button);
  });

  it('after를 주면 그 뒤에 있는 곳만 고른다', async () => {
    document.body.innerHTML =
      '<div id="anchor"><div id="before"><button>위</button></div><button>아래</button></div>';
    refocusWithin(
      document.getElementById('anchor')!,
      document.getElementById('before'),
    );
    await frame();

    expect(document.activeElement?.textContent).toBe('아래');
  });

  it('그사이 고객이 옮긴 포커스는 빼앗지 않는다', async () => {
    document.body.innerHTML =
      '<input aria-label="검색" /><div id="anchor"><button>다음</button></div>';
    refocusWithin(document.getElementById('anchor')!);
    const input = document.querySelector('input')!;
    input.focus();
    await frame();

    expect(document.activeElement).toBe(input);
  });
});
