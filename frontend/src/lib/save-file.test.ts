// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { saveFile, startDownload } from './save-file';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('saveFile', () => {
  it('보이지 않는 링크를 눌러 파일 이름으로 받고, 링크는 바로 빼고 임시 주소는 잠시 뒤에 지운다', () => {
    vi.useFakeTimers();
    const create = vi.fn(() => 'blob:fake');
    const revoke = vi.fn();
    // jsdom에는 임시 주소 함수가 없어 이 파일 안에서만 채운다
    URL.createObjectURL = create;
    URL.revokeObjectURL = revoke;
    const clicked: { href: string; download: string; inDocument: boolean }[] =
      [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push({
        href: this.href,
        download: this.download,
        inDocument: document.body.contains(this),
      });
    });

    const blob = new Blob(['%PDF-1.4'], { type: 'application/pdf' });
    saveFile(blob, 'quote-Q-1-r2.pdf');

    expect(create).toHaveBeenCalledWith(blob);
    expect(clicked).toEqual([
      { href: 'blob:fake', download: 'quote-Q-1-r2.pdf', inDocument: true },
    ]);
    expect(document.querySelector('a')).toBeNull();
    expect(revoke).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(revoke).toHaveBeenCalledWith('blob:fake');
  });
});

describe('startDownload', () => {
  it('보이지 않는 링크로 주소를 열어 받기를 시작하고 링크는 바로 뺀다(새 창 없음)', () => {
    const clicked: {
      href: string;
      target: string;
      rel: string;
      inDocument: boolean;
    }[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push({
        href: this.href,
        target: this.target,
        rel: this.rel,
        inDocument: document.body.contains(this),
      });
    });

    startDownload('https://storage.example.com/output.stl?X-Amz=1');

    expect(clicked).toEqual([
      {
        href: 'https://storage.example.com/output.stl?X-Amz=1',
        target: '',
        rel: 'noopener',
        inDocument: true,
      },
    ]);
    expect(document.querySelector('a')).toBeNull();
  });
});
