import { describe, expect, it } from 'vitest';
import { MAX_INTERPRET_TEXT } from './interpret';
import { addExample, startRequestText } from './start-request';

describe('startRequestText', () => {
  it('보낸 글이 없으면 요청 글을 보내지 않는다', () => {
    expect(startRequestText([])).toBeUndefined();
    expect(startRequestText(['  ', ''])).toBeUndefined();
  });

  it('보낸 순서대로 줄을 바꿔 잇고 앞뒤 공백은 뺀다', () => {
    expect(
      startRequestText([' 흰색으로 5개 ', '다음 주 금요일까지', ' ']),
    ).toBe('흰색으로 5개\n다음 주 금요일까지');
  });

  it('서버 한도(20,000자)를 넘기면 자른다', () => {
    const text = startRequestText([
      'a'.repeat(MAX_INTERPRET_TEXT),
      '넘치는 글',
    ]);
    expect(text).toHaveLength(MAX_INTERPRET_TEXT);
  });
});

describe('addExample', () => {
  it('입력창이 비어 있으면 예시만 채운다', () => {
    expect(addExample('', '흰색으로 5개')).toBe('흰색으로 5개');
    expect(addExample('  \n', '흰색으로 5개')).toBe('흰색으로 5개');
  });

  it('쓰던 글은 지우지 않고 뒤에 쉼표로 잇는다', () => {
    expect(addExample('표면은 매끈하게', '흰색으로 5개')).toBe(
      '표면은 매끈하게, 흰색으로 5개',
    );
    expect(addExample('표면은 매끈하게. ', '흰색으로 5개')).toBe(
      '표면은 매끈하게. 흰색으로 5개',
    );
  });

  it('같은 예시가 이미 있거나 한도를 넘기면 그대로 둔다', () => {
    expect(addExample('흰색으로 5개, 금요일까지', '흰색으로 5개')).toBe(
      '흰색으로 5개, 금요일까지',
    );
    const full = 'a'.repeat(MAX_INTERPRET_TEXT);
    expect(addExample(full, '흰색으로 5개')).toBe(full);
  });
});
