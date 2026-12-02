// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isDownloadUrl, saveFile, startDownload } from './save-file';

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
  it('보이지 않는 틀(iframe)로 주소를 열어 현재 화면을 떠나지 않고, 틀은 잠시 뒤에 뺀다', () => {
    vi.useFakeTimers();
    const url = 'https://storage.example.com/output.stl?X-Amz=1';

    startDownload(url);

    const frame = document.querySelector('iframe');
    expect(frame?.getAttribute('src')).toBe(url);
    expect(frame?.hidden).toBe(true);
    expect(frame?.getAttribute('aria-hidden')).toBe('true');
    expect(frame?.tabIndex).toBe(-1);
    // 링크를 눌러 현재 탭으로 열지 않는다(저장소 오류 페이지로 화면이 넘어가지 않게)
    expect(document.querySelector('a')).toBeNull();

    vi.advanceTimersByTime(30_000);
    expect(document.querySelector('iframe')).not.toBeNull();
    vi.runAllTimers();
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('http(s)가 아닌 주소는 틀을 만들지 않고 오류를 던진다(부르는 쪽이 받기 실패로 보여 준다)', () => {
    for (const url of [
      'javascript:alert(document.domain)',
      'data:text/html,<script>alert(1)</script>',
      'blob:https://flickdone.co.kr/1',
    ]) {
      expect(() => startDownload(url)).toThrow();
    }
    expect(document.querySelector('iframe')).toBeNull();
  });
});

describe('isDownloadUrl', () => {
  it('운영은 https만 받는다', () => {
    expect(isDownloadUrl('https://storage.example.com/a.stl', false)).toBe(
      true,
    );
    expect(isDownloadUrl('http://storage.example.com/a.stl', false)).toBe(
      false,
    );
    expect(isDownloadUrl('JavaScript:alert(1)', false)).toBe(false);
  });

  it('로컬 개발은 http도 받고, 상대 주소는 지금 화면 주소 기준으로 본다', () => {
    expect(isDownloadUrl('http://127.0.0.1:9000/a.stl', true)).toBe(true);
    // jsdom 화면 주소는 http://localhost:3000
    expect(isDownloadUrl('/api/v1/__storage/a.stl', true)).toBe(true);
    expect(isDownloadUrl('/api/v1/__storage/a.stl', false)).toBe(false);
    expect(isDownloadUrl('data:text/plain,x', true)).toBe(false);
  });
});
