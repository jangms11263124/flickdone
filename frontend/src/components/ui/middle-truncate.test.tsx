import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MiddleTruncate } from './middle-truncate';

describe('MiddleTruncate', () => {
  it('모델명은 뒤를 생략하고 전체 이름을 title로 남길 수 있다', () => {
    const name = '네모 블럭ㅇㅇㅇㅇㅇㅇㅇㅇㅇㅇㅇㅇㅇ';
    const html = renderToStaticMarkup(
      <MiddleTruncate text={name} ellipsis="end" />,
    );
    expect(html).toContain(`title="${name}"`);
    expect(html).toContain('truncate');
    expect(html).not.toContain('shrink-0');
    expect(html).not.toContain('sr-only');
  });
  it('10글자 이하는 나누지 않고 그대로 한 번만 쓴다', () => {
    const html = renderToStaticMarkup(<MiddleTruncate text="a.stl" />);

    expect(html.match(/a\.stl/g)).toHaveLength(2); // 글자 + title
    expect(html).not.toContain('sr-only');
    expect(html).not.toContain('aria-hidden');
  });

  it('길면 끝 10글자를 따로 남기고, 전체 이름은 화면 읽기용과 title로 둔다', () => {
    const name = 'housing_cover_assembly_v12.stl';
    const html = renderToStaticMarkup(<MiddleTruncate text={name} />);

    expect(html).toContain(`<span class="sr-only">${name}</span>`);
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain(`title="${name}"`);
    expect(html).toContain('>housing_cover_assemb</span>');
    expect(html).toContain('>ly_v12.stl</span>');
  });

  it('풀어쓴(NFD) 한글은 모아 쓴 뒤 글자 단위로 자른다', () => {
    const name = '브래킷_시제품_최종_수정본_v2.stl';
    const html = renderToStaticMarkup(
      <MiddleTruncate text={name.normalize('NFD')} />,
    );

    expect(html).toContain(`<span class="sr-only">${name}</span>`);
    expect(html).toContain('>수정본_v2.stl</span>');
  });
});
