// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { axeViolations, expectNoAxeViolations } from './test-axe';

afterEach(cleanup);

describe('axe 점검 도구', () => {
  it('이름 없는 버튼 · 이름 없는 링크 · 레이블 없는 입력 · 건너뛴 제목 단계를 위반으로 잡는다', async () => {
    render(
      <main>
        <h1>제목</h1>
        <h3>단계를 건너뛴 제목</h3>
        <button type="button" />
        <input type="text" />
        <a href="/x" /* NOSONAR: 이름 없는 링크를 axe가 잡는지 보는 시험 재료 */ />
      </main>,
    );
    const ids = (await axeViolations()).map((violation) => violation.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        'button-name',
        'label',
        'link-name',
        'heading-order',
      ]),
    );
    await expect(expectNoAxeViolations()).rejects.toThrow(/접근성 위반/);
  });

  it('올바른 마크업은 통과한다', async () => {
    render(
      <main>
        <h1>제목</h1>
        <label>
          이름{' '}
          <input type="text" />
        </label>
        <button type="button">저장</button>
      </main>,
    );
    await expectNoAxeViolations();
  });
});
