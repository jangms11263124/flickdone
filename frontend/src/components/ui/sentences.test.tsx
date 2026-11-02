import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Sentences } from './sentences';

const SPAN = '<span class="min-w-0">';

describe('Sentences', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('문장마다 줄을 바꾸고 띄어쓰기는 남긴다', () => {
    const html = renderToStaticMarkup(
      <Sentences text="파일을 보내지 못했어요. 다시 시도해주세요." />,
    );

    expect(html).toBe(
      `${SPAN}파일을 보내지 못했어요. <br/>다시 시도해주세요.</span>`,
    );
  });

  it('물음표 · 느낌표 뒤에서도 나눈다', () => {
    const html = renderToStaticMarkup(
      <Sentences text="이대로 받을까요? 다시 골라도 돼요! 끝" />,
    );

    expect(html.match(/<br\/>/g)).toHaveLength(2);
  });

  it('한 문장이면 그대로 둔다', () => {
    expect(
      renderToStaticMarkup(<Sentences text="확인할 문제가 없어요." />),
    ).toBe(`${SPAN}확인할 문제가 없어요.</span>`);
  });

  it('숫자 뒤 마침표(날짜 · 소수)에서는 나누지 않는다', () => {
    const html = renderToStaticMarkup(
      <Sentences text="2026. 11. 14. 오후 3:00까지 유효해요. 1.0mm보다 두껍게 해주세요." />,
    );

    expect(html).toBe(
      `${SPAN}2026. 11. 14. 오후 3:00까지 유효해요. <br/>1.0mm보다 두껍게 해주세요.</span>`,
    );
  });

  it('앞뒤 공백 · 줄바꿈으로 빈 줄을 만들지 않고, 글 안의 줄바꿈은 살린다', () => {
    const html = renderToStaticMarkup(
      <Sentences text={'  확인 중이에요.\n\n결과는 메일로 알려드려요.\n'} />,
    );

    expect(html).toBe(
      `${SPAN}확인 중이에요. <br/>결과는 메일로 알려드려요.</span>`,
    );
  });

  it('글이 비면 아무것도 그리지 않는다', () => {
    expect(renderToStaticMarkup(<Sentences text=" " />)).toBe('');
  });

  it('같은 문장이 두 번 나와도 key가 겹치지 않는다', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    const html = renderToStaticMarkup(
      <Sentences text="다시 시도해주세요. 다시 시도해주세요." />,
    );

    expect(html.match(/다시 시도해주세요\./g)).toHaveLength(2);
    expect(error).not.toHaveBeenCalled();
  });
});
