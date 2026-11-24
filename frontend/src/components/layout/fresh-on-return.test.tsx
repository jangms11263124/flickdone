// @vitest-environment jsdom
import { Activity, useState } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { FreshOnReturn } from './fresh-on-return';

afterEach(cleanup);

function Counter() {
  const [count, setCount] = useState(0);
  return (
    <button type="button" onClick={() => setCount((value) => value + 1)}>
      {count}
    </button>
  );
}

/** cacheComponents가 떠난 화면을 숨기듯 Activity로 숨겼다 다시 보인다 */
function Screen({
  shown,
  fresh,
}: Readonly<{ shown: boolean; fresh: boolean }>) {
  return (
    <Activity mode={shown ? 'visible' : 'hidden'}>
      {fresh ? (
        <FreshOnReturn>
          <Counter />
        </FreshOnReturn>
      ) : (
        <Counter />
      )}
    </Activity>
  );
}

describe('FreshOnReturn', () => {
  it('숨었다가 다시 보이면 안을 처음 상태로 그린다', async () => {
    const { rerender } = render(<Screen shown fresh />);
    fireEvent.click(screen.getByRole('button'));
    expect(screen.getByRole('button').textContent).toBe('1');

    await act(async () => rerender(<Screen shown={false} fresh />));
    await act(async () => rerender(<Screen shown fresh />));
    expect(screen.getByRole('button').textContent).toBe('0');
  });

  it('감싸지 않으면 숨었다 돌아와도 상태가 남는다(비교)', async () => {
    const { rerender } = render(<Screen shown fresh={false} />);
    fireEvent.click(screen.getByRole('button'));

    await act(async () => rerender(<Screen shown={false} fresh={false} />));
    await act(async () => rerender(<Screen shown fresh={false} />));
    expect(screen.getByRole('button').textContent).toBe('1');
  });
});
