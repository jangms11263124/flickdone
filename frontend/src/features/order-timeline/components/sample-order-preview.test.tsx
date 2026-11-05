// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SampleOrderPreview } from './sample-order-preview';

const navigation = vi.hoisted(() => ({ orderNo: 'ORD-261022-0003' }));
vi.mock('next/navigation', () => ({
  useParams: () => ({ orderNo: navigation.orderNo }),
}));

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const flush = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(200);
  });

describe('샘플 주문 미리보기 (운영자 주문 상세)', () => {
  it('실제 주문번호는 기존 화면 그대로이고 샘플 이력을 요청하지 않는다', async () => {
    navigation.orderNo = 'ORD-261022-0003';
    render(
      <SampleOrderPreview>
        <p>기존 화면</p>
      </SampleOrderPreview>,
    );
    await flush();

    expect(screen.getByText('기존 화면')).toBeTruthy();
    expect(screen.queryByRole('list')).toBeNull();
    expect(screen.queryByText('샘플 데이터')).toBeNull();
  });

  it('샘플 주문번호는 샘플 데이터임을 알리고 상태 코드로 보인다', async () => {
    navigation.orderNo = 'ORD-SAMPLE-REJECTED';
    render(
      <SampleOrderPreview>
        <p>기존 화면</p>
      </SampleOrderPreview>,
    );
    await flush();

    expect(screen.queryByText('기존 화면')).toBeNull();
    expect(
      screen.getByRole('heading', { level: 1, name: '주문 상세' }),
    ).toBeTruthy();
    expect(screen.getByText('샘플 데이터')).toBeTruthy();
    expect(screen.getByText('ORD-SAMPLE-REJECTED')).toBeTruthy();
    expect(screen.getAllByText('REJECTED').length).toBeGreaterThan(0);
  });
});
