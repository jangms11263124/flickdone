// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExhibitQrCard } from './exhibit-qr-card';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  globalThis.history.replaceState({}, '', '/');
});

describe('작품 QR 카드', () => {
  it('선택한 작품의 공개 상세 주소만 QR과 링크에 사용한다', () => {
    globalThis.history.replaceState(
      {},
      '',
      '/tactilemuseum/0012?from=list#artwork',
    );
    render(<ExhibitQrCard number={12} title="밤하늘" artist="작가" />);

    const url = `${globalThis.location.origin}/tactilemuseum/12`;
    expect(screen.getByRole('link').getAttribute('href')).toBe(url);
    expect(screen.getByRole('link').textContent).toBe(url);
    const qr = screen.getByRole('img', {
      name: '12번 밤하늘 작품 페이지 QR 코드',
    });
    expect(qr.tagName.toLowerCase()).toBe('svg');
    expect(qr.querySelectorAll('path').length).toBeGreaterThan(0);
    expect(screen.getByText('12번 작품')).toBeTruthy();
    expect(screen.getByText('작가')).toBeTruthy();
  });

  it('출력하기를 누르면 브라우저 인쇄를 연다', () => {
    const print = vi.spyOn(globalThis, 'print').mockImplementation(() => {});
    render(<ExhibitQrCard number={7} title="강변" artist={null} />);

    expect(screen.getByText('작자 미상')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '출력하기' }));
    expect(print).toHaveBeenCalledOnce();
  });

  it('다른 작품으로 바뀌면 QR과 링크도 그 작품의 주소로 바뀐다', () => {
    const { rerender } = render(
      <ExhibitQrCard number={12} title="밤하늘" artist={null} />,
    );
    const previousModules = screen
      .getByRole('img')
      .querySelector('path:last-child')
      ?.getAttribute('d');

    rerender(<ExhibitQrCard number={7} title="강변" artist={null} />);

    expect(screen.getByRole('link').getAttribute('href')).toBe(
      `${globalThis.location.origin}/tactilemuseum/7`,
    );
    const qr = screen.getByRole('img', {
      name: '7번 강변 작품 페이지 QR 코드',
    });
    expect(qr.querySelector('path:last-child')?.getAttribute('d')).not.toBe(
      previousModules,
    );
  });

  it('서버에서는 잘못된 QR 주소를 만들지 않고 준비 상태를 표시한다', () => {
    const html = renderToString(
      <ExhibitQrCard number={12} title="밤하늘" artist={null} />,
    );
    expect(html).toContain('QR 코드를 준비하고 있어요.');
    const document = new DOMParser().parseFromString(html, 'text/html');
    expect(document.querySelector('[data-artwork-qr] svg')).toBeNull();
    expect(document.querySelector('button')?.disabled).toBe(true);
  });
});
