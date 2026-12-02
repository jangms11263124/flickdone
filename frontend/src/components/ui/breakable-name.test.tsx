import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BreakableName } from './breakable-name';

describe('BreakableName', () => {
  it('_ · - · . 뒤에만 줄바꿈 자리를 두고, 화면 읽기에는 전체 이름을 한 번 둔다', () => {
    const name = 'phone_holder-v3.stl';
    const html = renderToStaticMarkup(<BreakableName name={name} />);

    expect(html).toBe(
      `<span class="sr-only select-none">${name}</span>` +
        '<span aria-hidden="true">phone_<wbr/>holder-<wbr/>v3.<wbr/>stl</span>',
    );
  });

  it('나눌 곳이 없는 이름은 줄바꿈 자리 없이 그대로 쓴다', () => {
    const html = renderToStaticMarkup(<BreakableName name="bracket" />);

    expect(html).not.toContain('<wbr');
    expect(html.match(/bracket/g)).toHaveLength(2); // 화면 읽기용 + 보이는 글자
  });

  it.each([
    ['a_', 'a_'],
    ['__', '_<wbr/>_'],
    ['.stl', '.<wbr/>stl'],
    ['', ''],
  ])('끝 · 처음 · 연속 구분자도 조각을 빠뜨리지 않는다(%j)', (name, shown) => {
    const html = renderToStaticMarkup(<BreakableName name={name} />);

    expect(html).toBe(
      `<span class="sr-only select-none">${name}</span>` +
        `<span aria-hidden="true">${shown}</span>`,
    );
  });
});
