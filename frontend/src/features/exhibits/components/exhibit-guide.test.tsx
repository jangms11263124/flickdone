// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
} from '@/lib/api/test-backend';
import type { PublicExhibit } from '../api/exhibits-api';
import { ExhibitGuide } from './exhibit-guide';

const LOOKUP_12 = 'GET /api/v1/exhibits/12';
const exhibit: PublicExhibit = {
  number: 12,
  title: '물레방아',
  artist: null,
  description: '나무로 만든 물레방아예요. 손으로 돌려보세요.',
  audioUrl: 'https://storage.test/exhibits/a.mp3?get',
  imageUrl: null,
  modelUrl: null,
  modelFormat: null,
  orderable: false,
};

/** 크롬의 webkitSpeechRecognition 흉내. 시작한 인식기를 모아 두고 마지막 것을 밖에서 움직인다 */
const started: FakeRecognition[] = [];
const lastRecognition = () => started.at(-1);
class FakeRecognition {
  lang = '';
  interimResults = true;
  maxAlternatives = 1;
  onresult: ((event: { results: { transcript: string }[][] }) => void) | null =
    null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  onstart: (() => void) | null = null;
  start = vi.fn(() => {
    started.push(this);
  });
  abort = vi.fn();
  /** 마이크가 열림 */
  open() {
    act(() => this.onstart?.());
  }
  hear(...transcripts: string[]) {
    act(() => {
      this.onresult?.({
        results: [transcripts.map((transcript) => ({ transcript }))],
      });
      this.onend?.();
    });
  }
  fail(error: string) {
    act(() => {
      this.onerror?.({ error });
      this.onend?.();
    });
  }
}

let play: ReturnType<typeof vi.fn<() => Promise<void>>>;
beforeEach(() => {
  play = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  started.length = 0;
});

const numberInput = () => screen.getByLabelText('작품 번호');
function search(value: string) {
  fireEvent.change(numberInput(), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: '듣기' }));
}

describe('ExhibitGuide', () => {
  it.each([false, true])(
    '작품 안내는 단말형(%s)에서도 번호·설명·음성만 제공한다',
    async (kiosk) => {
      fakeBackend({
        [LOOKUP_12]: () =>
          json(200, {
            ...exhibit,
            imageUrl: 'https://storage.test/original.jpg',
            modelUrl: 'https://storage.test/model.stl',
            modelFormat: 'STL',
            orderable: true,
          }),
      });
      render(<ExhibitGuide kiosk={kiosk} />);
      search('12');
      expect(
        await screen.findByRole('heading', { level: 2, name: '물레방아' }),
      ).toBeTruthy();
      expect(screen.getByLabelText('물레방아 음성 안내')).toBeTruthy();
      expect(screen.queryByRole('img')).toBeNull();
      expect(
        screen.queryByRole('group', { name: '작품 감상 방식' }),
      ).toBeNull();
      expect(
        screen.queryByRole('link', { name: '로그인하고 견적 받기' }),
      ).toBeNull();
    },
  );
  it('번호를 넣으면 설명을 보이고 녹음을 바로 재생한다', async () => {
    const calls = fakeBackend({ [LOOKUP_12]: () => json(200, exhibit) });
    render(<ExhibitGuide />);
    search('012');
    expect(
      await screen.findByRole('heading', { level: 2, name: '물레방아' }),
    ).toBeTruthy();
    const audio = screen.getByLabelText('물레방아 음성 안내');
    expect(audio.getAttribute('src')).toBe(exhibit.audioUrl);
    expect(screen.getByText(/손으로 돌려보세요/)).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('12번 물레방아');
    await waitFor(() => expect(play).toHaveBeenCalled());
    // 로그인 토큰 없이 부른다 (공개 API)
    expect(calls[0]?.headers.get('Authorization')).toBeNull();
  });

  it.each(['', '0', '10000', 'abc'])(
    '번호가 1~9999 숫자가 아니면(%s) 부르지 않고 칸 오류',
    (value) => {
      const calls = fakeBackend({});
      render(<ExhibitGuide />);
      search(value);
      expect(
        screen.getByText('1부터 9999까지 숫자를 입력해주세요.'),
      ).toBeTruthy();
      expect(document.activeElement).toBe(numberInput());
      expect(calls).toHaveLength(0);
    },
  );

  it.each([
    [
      apiError(404, 'NOT_FOUND'),
      '12번 작품이 없어요. 번호를 다시 확인해주세요.',
    ],
    [apiError(429, 'RATE_LIMITED'), '잠시 후 다시 시도해주세요.'],
    [
      apiError(503, 'STORAGE_UNAVAILABLE'),
      '작품을 불러오지 못했어요. 다시 시도해주세요.',
    ],
  ])('조회 실패는 화면 문구로 알린다 (%#)', async (response, message) => {
    fakeBackend({ [LOOKUP_12]: () => response });
    render(<ExhibitGuide />);
    search('12');
    expect((await screen.findByRole('alert')).textContent).toBe(message);
  });

  it('음성이 아직 없으면 설명만 보이고 재생하지 않는다', async () => {
    fakeBackend({
      [LOOKUP_12]: () => json(200, { ...exhibit, audioUrl: null }),
    });
    render(<ExhibitGuide />);
    search('12');
    expect(
      await screen.findByText('음성 안내는 준비 중이에요. 설명을 읽어주세요.'),
    ).toBeTruthy();
    expect(screen.queryByLabelText('물레방아 음성 안내')).toBeNull();
    expect(play).not.toHaveBeenCalled();
  });

  it('브라우저가 자동 재생을 막으면 재생 버튼을 누르게 안내한다', async () => {
    play.mockRejectedValue(new DOMException('blocked', 'NotAllowedError'));
    fakeBackend({ [LOOKUP_12]: () => json(200, exhibit) });
    render(<ExhibitGuide />);
    search('12');
    expect(
      await screen.findByText('재생 버튼을 눌러 들어주세요.'),
    ).toBeTruthy();
  });

  it('재생 주소가 만료돼 실패하면 한 번만 새로 받는다', async () => {
    const calls = fakeBackend({ [LOOKUP_12]: () => json(200, exhibit) });
    render(<ExhibitGuide />);
    search('12');
    fireEvent.error(await screen.findByLabelText('물레방아 음성 안내'));
    await waitFor(() => expect(countCalls(calls, LOOKUP_12)).toBe(2));
    fireEvent.error(await screen.findByLabelText('물레방아 음성 안내'));
    await act(() => Promise.resolve());
    expect(countCalls(calls, LOOKUP_12)).toBe(2);
  });

  it('단말형은 큰 말하기 버튼이 주 행동이고, 말한 번호로 바로 찾는다', async () => {
    vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
    const calls = fakeBackend({ [LOOKUP_12]: () => json(200, exhibit) });
    render(<ExhibitGuide kiosk />);
    expect(
      screen.getByRole('heading', { level: 1, name: '번호를 말해주세요' }),
    ).toBeTruthy();
    const speak = screen.getByRole('button', { name: '말하기' });
    expect(speak.dataset.variant).toBe('primary');
    expect(screen.getByRole('button', { name: '듣기' }).dataset.variant).toBe(
      'secondary',
    );
    fireEvent.click(speak);
    lastRecognition()?.hear('십이 번');
    expect(
      await screen.findByRole('heading', { level: 2, name: '물레방아' }),
    ).toBeTruthy();
    expect(countCalls(calls, LOOKUP_12)).toBe(1);
  });

  it('단말형도 음성 인식이 없으면 번호 입력을 주 행동으로 둔다', () => {
    render(<ExhibitGuide kiosk />);
    expect(
      screen.getByRole('heading', { level: 1, name: '번호를 입력해주세요' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: '말하기' })).toBeNull();
    expect(screen.getByRole('button', { name: '듣기' }).dataset.variant).toBe(
      'primary',
    );
    expect(numberInput()).toBeTruthy();
  });

  it('음성 인식을 지원하지 않으면 말하기 버튼이 없다', () => {
    render(<ExhibitGuide />);
    expect(screen.queryByRole('button', { name: '말하기' })).toBeNull();
  });

  it('번호를 말하면 칸에 넣고 바로 찾는다', async () => {
    vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
    const calls = fakeBackend({ [LOOKUP_12]: () => json(200, exhibit) });
    render(<ExhibitGuide />);
    fireEvent.click(screen.getByRole('button', { name: '말하기' }));
    expect(lastRecognition()?.lang).toBe('ko-KR');
    lastRecognition()?.hear('안녕하세요', '십이 번');
    expect((numberInput() as HTMLInputElement).value).toBe('12');
    expect(
      await screen.findByRole('heading', { level: 2, name: '물레방아' }),
    ).toBeTruthy();
    expect(countCalls(calls, LOOKUP_12)).toBe(1);
  });

  it('마이크가 열리기 전에는 준비 중, 열린 뒤에 듣는 중으로 보인다', () => {
    vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
    fakeBackend({});
    render(<ExhibitGuide />);
    fireEvent.click(screen.getByRole('button', { name: '말하기' }));
    expect(screen.getByRole('button', { name: /준비 중/ })).toBeTruthy();
    lastRecognition()?.open();
    expect(screen.getByRole('button', { name: /듣는 중/ })).toBeTruthy();
    lastRecognition()?.hear('안녕하세요');
    expect(screen.getByRole('button', { name: '말하기' })).toBeTruthy();
  });

  it.each([
    [
      '알아듣지 못함',
      () => lastRecognition()?.hear('안녕하세요'),
      '‘7번’처럼 번호 뒤에 ‘번’을 붙여 말해주세요.',
    ],
    [
      '마이크 거부',
      () => lastRecognition()?.fail('not-allowed'),
      '마이크를 쓸 수 없어요. 번호를 입력해주세요.',
    ],
  ])('말하기 실패(%s)는 안내하고 부르지 않는다', (_, act, message) => {
    vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
    const calls = fakeBackend({});
    render(<ExhibitGuide />);
    fireEvent.click(screen.getByRole('button', { name: '말하기' }));
    act();
    expect(screen.getByRole('alert').textContent).toBe(message);
    expect(calls).toHaveLength(0);
  });
});
