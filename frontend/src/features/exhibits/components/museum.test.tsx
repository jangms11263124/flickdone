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
import { useContext } from 'react';
import { useSessionStore } from '@/features/auth/stores/session-store';
import type { ModelViewerProps } from '@/features/model-viewer/types';
import { ViewerPaletteContext } from '@/features/model-viewer/components/viewer-palette';
import { setAccessToken } from '@/lib/api';
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
} from '@/lib/api/test-backend';
import { expectNoAxeViolations } from '@/lib/test-axe';
import type { PublicExhibit } from '../api/exhibits-api';
import { ExhibitArtwork } from './exhibit-artwork';
import { MuseumGuide } from './museum-guide';
import { MuseumCollection } from './museum-collection';
import { MuseumShell } from './museum-shell';
import { resetCollectionVisits } from '../utils/museum-visit';
import TactileMuseumPage from '@/app/tactilemuseum/page';
import ExhibitsLayout from '@/app/exhibits/layout';
import ExhibitsPage from '@/app/exhibits/page';

const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('next/dynamic', () => ({
  default: () =>
    function Preview({ model, onLoadError, onRetry }: ModelViewerProps) {
      return (
        <div
          data-testid="model"
          data-format={model?.format}
          data-url={model?.url}
          data-cache-key={model?.cacheKey}
        >
          {model?.label}
          <button
            onClick={() => onLoadError?.(model?.key ?? '', 'URL_REJECTED')}
          >
            주소 만료 재현
          </button>
          <button onClick={onRetry}>모델 다시 불러오기</button>
        </div>
      );
    },
}));

const exhibit: PublicExhibit = {
  number: 12,
  title: '밤하늘',
  artist: '작가',
  description: '하늘의 흐름을 감상해보세요.',
  imageUrl: 'https://storage.test/art.jpg',
  audioUrl: null,
  modelUrl: 'https://storage.test/art.stl',
  modelFormat: 'STL',
  orderable: true,
};
const listRoute = 'GET /api/v1/exhibits';
const detailRoute = 'GET /api/v1/exhibits/12';

beforeEach(() => {
  resetCollectionVisits();
  useSessionStore.setState({ status: 'guest', user: null });
  setAccessToken(null);
  push.mockReset();
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('미술관 목록과 감상', () => {
  it('미술관 홈에는 번호 입력과 음성 번호 검색 없이 작품 목록을 제공한다', async () => {
    const calls = fakeBackend({ [listRoute]: () => json(200, { items: [] }) });
    render(<TactileMuseumPage />);
    expect(await screen.findByText(/전시할 작품을 준비 중/)).toBeTruthy();
    expect(screen.queryByLabelText('작품 번호')).toBeNull();
    expect(screen.queryByText('번호로 작품 찾기')).toBeNull();
    expect(screen.queryByRole('button', { name: '말하기' })).toBeNull();
    expect(calls).toHaveLength(1);
    expect(countCalls(calls, listRoute)).toBe(1);
  });
  it('공개 목록은 인증 없이 조회하고 상세 주소로 연결한다', async () => {
    const calls = fakeBackend({
      [listRoute]: () => json(200, { items: [exhibit] }),
    });
    render(<MuseumCollection />);
    const link = await screen.findByRole('link', { name: /밤하늘/ });
    expect(link.getAttribute('href')).toBe('/tactilemuseum/12');
    expect(calls[0]?.headers.get('Authorization')).toBeNull();
    expect(screen.getByRole('img').getAttribute('alt')).toBe('밤하늘 원화');
  });
  it('빈 목록을 안내한다', async () => {
    fakeBackend({ [listRoute]: () => json(200, { items: [] }) });
    render(<MuseumCollection />);
    expect(await screen.findByText(/전시할 작품을 준비 중/)).toBeTruthy();
  });
  it('사진 갱신은 해당 작품만 조회하며 다른 카드의 이미지와 DOM을 유지한다', async () => {
    const items = Array.from({ length: 9 }, (_, index) => ({
      ...exhibit,
      number: index + 12,
      title: `작품 ${index + 12}`,
      imageUrl: `https://storage.test/${index + 12}.jpg`,
    }));
    const calls = fakeBackend({
      [listRoute]: () => json(200, { items }),
      [detailRoute]: () =>
        json(200, {
          ...exhibit,
          imageUrl: 'https://storage.test/12-renewed.jpg',
        }),
    });
    render(<MuseumCollection />);
    const failed = await screen.findByAltText('작품 12 원화');
    const kept = screen.getByAltText('작품 13 원화');
    const keptLink = screen.getByRole('link', { name: /작품 13/ });
    fireEvent.error(failed);
    await waitFor(() =>
      expect(screen.getByAltText('작품 12 원화').getAttribute('src')).toBe(
        'https://storage.test/12-renewed.jpg',
      ),
    );
    expect(screen.getByAltText('작품 13 원화')).toBe(kept);
    expect(screen.getByRole('link', { name: /작품 13/ })).toBe(keptLink);
    expect(kept.getAttribute('src')).toBe(items[1]?.imageUrl);
    expect(screen.getAllByRole('link')).toHaveLength(9);
    expect(countCalls(calls, listRoute)).toBe(1);
    expect(countCalls(calls, detailRoute)).toBe(1);
    fireEvent.error(screen.getByAltText('작품 12 원화'));
    expect(countCalls(calls, detailRoute)).toBe(1);
  });
  it.each([429, 503])(
    '사진 갱신이 %s로 실패해도 기존 카드와 정상 사진을 유지한다',
    async (status) => {
      const items = Array.from({ length: 9 }, (_, index) => ({
        ...exhibit,
        number: index + 12,
        title: `작품 ${index + 12}`,
        imageUrl: `https://storage.test/${index + 12}.jpg`,
      }));
      let resolve: (response: Response) => void = () => {};
      const response = new Promise<Response>((done) => {
        resolve = done;
      });
      const calls = fakeBackend({
        [listRoute]: () => json(200, { items }),
        [detailRoute]: () => response,
      });
      render(<MuseumCollection />);
      const failed = await screen.findByAltText('작품 12 원화');
      const kept = screen.getByAltText('작품 13 원화');
      fireEvent.error(failed);
      await act(async () =>
        resolve(
          apiError(
            status,
            status === 429 ? 'RATE_LIMITED' : 'STORAGE_UNAVAILABLE',
          ),
        ),
      );
      expect(screen.getAllByRole('link')).toHaveLength(9);
      expect(screen.getByAltText('작품 13 원화')).toBe(kept);
      expect(screen.getByText('원화를 불러오지 못했어요.')).toBeTruthy();
      expect(screen.queryByText('작품 목록을 불러오지 못했어요.')).toBeNull();
      expect(countCalls(calls, listRoute)).toBe(1);
    },
  );
  it('목록 실패 후 다시 불러올 수 있다', async () => {
    let attempts = 0;
    fakeBackend({
      [listRoute]: () =>
        ++attempts === 1
          ? apiError(503, 'STORAGE_UNAVAILABLE')
          : json(200, { items: [exhibit] }),
    });
    render(<MuseumCollection />);
    fireEvent.click(
      await screen.findByRole('button', { name: '다시 불러오기' }),
    );
    expect(await screen.findByRole('link', { name: /밤하늘/ })).toBeTruthy();
  });
  it('직접 연 작품 주소는 번호를 자동 조회한다', async () => {
    fakeBackend({
      [detailRoute]: () => json(200, { ...exhibit, orderable: false }),
    });
    render(<MuseumGuide initialNumber={12} />);
    expect(await screen.findByRole('heading', { name: '밤하늘' })).toBeTruthy();
    expect(screen.queryByLabelText('작품 번호')).toBeNull();
    expect(screen.queryByRole('button', { name: '말하기' })).toBeNull();
  });
  it('브라우저가 자동 재생을 막으면 화면 전체 듣기 덮개에 포커스를 두고 누르면 재생한다', async () => {
    const play = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockRejectedValueOnce(new DOMException('blocked', 'NotAllowedError'))
      .mockResolvedValue(undefined);
    fakeBackend({
      [detailRoute]: () =>
        json(200, { ...exhibit, audioUrl: 'https://storage.test/a.mp3' }),
    });
    render(<MuseumGuide initialNumber={12} />);
    const button = await screen.findByRole('button', {
      name: '밤하늘 화면을 눌러 음성 안내 듣기',
    });
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    expect(play).toHaveBeenCalledTimes(2);
    fireEvent.play(screen.getByLabelText('밤하늘 음성 안내'));
    expect(screen.queryByRole('button', { name: /음성 안내 듣기/ })).toBeNull();
  });
  it('파일 오류로 재생이 실패하면 덮개를 띄우지 않는다', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValue(
      new DOMException('bad file', 'NotSupportedError'),
    );
    fakeBackend({
      [detailRoute]: () =>
        json(200, { ...exhibit, audioUrl: 'https://storage.test/a.mp3' }),
    });
    render(<MuseumGuide initialNumber={12} />);
    expect(await screen.findByRole('heading', { name: '밤하늘' })).toBeTruthy();
    await act(async () => {});
    expect(screen.queryByRole('button', { name: /음성 안내 듣기/ })).toBeNull();
  });
  it('덮개를 눌러도 재생이 실패하면 덮개를 닫고 실패를 안내한다', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play')
      .mockRejectedValueOnce(new DOMException('blocked', 'NotAllowedError'))
      .mockRejectedValue(new DOMException('bad file', 'NotSupportedError'));
    fakeBackend({
      [detailRoute]: () =>
        json(200, { ...exhibit, audioUrl: 'https://storage.test/a.mp3' }),
    });
    render(<MuseumGuide initialNumber={12} />);
    fireEvent.click(
      await screen.findByRole('button', { name: /음성 안내 듣기/ }),
    );
    expect((await screen.findByRole('alert')).textContent).toContain(
      '음성 안내를 재생하지 못했어요',
    );
    expect(screen.queryByRole('button', { name: /음성 안내 듣기/ })).toBeNull();
  });
  it('주소를 새로 받아도 파일을 못 읽으면 덮개를 닫고 실패를 안내한다', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValue(
      new DOMException('blocked', 'NotAllowedError'),
    );
    const calls = fakeBackend({
      [detailRoute]: () =>
        json(200, { ...exhibit, audioUrl: 'https://storage.test/a.mp3' }),
    });
    render(<MuseumGuide initialNumber={12} />);
    await screen.findByRole('button', { name: /음성 안내 듣기/ });
    fireEvent.error(screen.getByLabelText('밤하늘 음성 안내'));
    await waitFor(() => expect(countCalls(calls, detailRoute)).toBe(2));
    fireEvent.error(await screen.findByLabelText('밤하늘 음성 안내'));
    expect((await screen.findByRole('alert')).textContent).toContain(
      '음성 안내를 재생하지 못했어요',
    );
    expect(screen.queryByRole('button', { name: /음성 안내 듣기/ })).toBeNull();
  });
  it('자동 재생이 되면 듣기 덮개를 보이지 않는다', async () => {
    fakeBackend({
      [detailRoute]: () =>
        json(200, { ...exhibit, audioUrl: 'https://storage.test/a.mp3' }),
    });
    render(<MuseumGuide initialNumber={12} />);
    expect(await screen.findByRole('heading', { name: '밤하늘' })).toBeTruthy();
    await act(async () => {});
    expect(screen.queryByRole('button', { name: /음성 안내 듣기/ })).toBeNull();
  });
  it('목록에서 고른 작품은 음성을 저절로 틀지 않고, QR로 연 작품만 튼다 (5차 QA)', async () => {
    const play = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockResolvedValue(undefined);
    fakeBackend({
      [listRoute]: () => json(200, { items: [exhibit] }),
      [detailRoute]: () =>
        json(200, { ...exhibit, audioUrl: 'https://storage.test/a.mp3' }),
    });
    // QR: 주소를 바로 열면 튼다
    const qr = render(<MuseumGuide initialNumber={12} />);
    expect(await screen.findByRole('heading', { name: '밤하늘' })).toBeTruthy();
    await waitFor(() => expect(play).toHaveBeenCalledTimes(1));
    qr.unmount();
    // 목록에서 누르고 들어오면 틀지 않는다
    render(<MuseumCollection />);
    fireEvent.click(await screen.findByRole('link', { name: /밤하늘/ }));
    cleanup();
    play.mockClear();
    render(<MuseumGuide initialNumber={12} />);
    expect(await screen.findByLabelText('밤하늘 음성 안내')).toBeTruthy();
    await act(async () => {});
    expect(play).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /음성 안내 듣기/ })).toBeNull();
  });
  it('미술관 작품에는 견적 받기 버튼과 로그인 안내가 없다 (5차 QA)', async () => {
    fakeBackend({ [detailRoute]: () => json(200, exhibit) });
    render(<MuseumGuide initialNumber={12} />);
    expect(await screen.findByRole('heading', { name: '밤하늘' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /견적/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /견적/ })).toBeNull();
  });
  it.each(['STL', 'OBJ'] as const)(
    '%s 모델은 감상 방식을 선택한 뒤에만 불러온다',
    (format) => {
      render(<ExhibitArtwork exhibit={{ ...exhibit, modelFormat: format }} />);
      expect(screen.queryByTestId('model')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: '촉각 모델 보기' }));
      expect(screen.getByTestId('model').getAttribute('data-format')).toBe(
        format.toLowerCase(),
      );
      fireEvent.click(screen.getByRole('button', { name: '원화 보기' }));
      expect(screen.queryByTestId('model')).toBeNull();
    },
  );
  it('다른 화면에 갔다 와도 원화 보기로 시작하고, 모델은 저장소 경로로 기억한다 (5차 QA)', async () => {
    const { Activity } = await import('react');
    const view = render(
      <Activity mode="visible">
        <ExhibitArtwork exhibit={exhibit} />
      </Activity>,
    );
    fireEvent.click(screen.getByRole('button', { name: '촉각 모델 보기' }));
    expect(screen.getByTestId('model')).toBeTruthy();
    view.rerender(
      <Activity mode="hidden">
        <ExhibitArtwork exhibit={exhibit} />
      </Activity>,
    );
    view.rerender(
      <Activity mode="visible">
        <ExhibitArtwork exhibit={exhibit} />
      </Activity>,
    );
    await waitFor(() =>
      expect(
        screen
          .getByRole('button', { name: '원화 보기' })
          .getAttribute('aria-pressed'),
      ).toBe('true'),
    );
    expect(screen.queryByTestId('model')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '촉각 모델 보기' }));
    expect(screen.getByTestId('model').getAttribute('data-cache-key')).toBe(
      'exhibit:12:/art.stl',
    );
  });
  it('공개 모델이 없으면 3D 대신 준비 중 안내를 보인다', () => {
    render(
      <ExhibitArtwork
        exhibit={{ ...exhibit, modelUrl: null, modelFormat: null }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '촉각 모델 보기' }));
    expect(screen.getByText(/공개된 촉각 모델이 아직 없어요/)).toBeTruthy();
    expect(screen.queryByTestId('model')).toBeNull();
  });
  it('만료 모델 주소는 한 번만 자동 갱신하며 선택한 감상 방식을 유지한다', async () => {
    const calls = fakeBackend({
      [detailRoute]: () =>
        json(200, { ...exhibit, modelUrl: 'https://storage.test/new.stl' }),
    });
    render(<ExhibitArtwork exhibit={exhibit} />);
    fireEvent.click(screen.getByRole('button', { name: '촉각 모델 보기' }));
    fireEvent.click(screen.getByRole('button', { name: '주소 만료 재현' }));
    await waitFor(() =>
      expect(screen.getByTestId('model').getAttribute('data-url')).toBe(
        'https://storage.test/new.stl',
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: '주소 만료 재현' }));
    expect(countCalls(calls, detailRoute)).toBe(1);
  });
  it('이미지 갱신 실패 시 이전 이미지로 되돌아가지 않고 수동 재시도를 제공한다', async () => {
    const calls = fakeBackend({
      [detailRoute]: () => apiError(404, 'NOT_FOUND'),
    });
    render(<ExhibitArtwork exhibit={exhibit} />);
    fireEvent.error(screen.getByRole('img'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('img')).toBeNull();
    expect(countCalls(calls, detailRoute)).toBe(1);
    expect(
      screen.getByRole('button', { name: '작품 자료 새로 불러오기' }),
    ).toBeTruthy();
  });
});

describe('미술관 전용 테마', () => {
  it('/exhibits는 단말형 번호 찾기와 고대비 버튼만 제공한다', () => {
    render(
      <ExhibitsLayout params={Promise.resolve({})}>
        <ExhibitsPage />
      </ExhibitsLayout>,
    );
    expect(
      screen.getByRole('heading', { name: '번호를 입력해주세요' }),
    ).toBeTruthy();
    expect(screen.getByLabelText('작품 번호')).toBeTruthy();
    expect(screen.getByRole('button', { name: '고대비' })).toBeTruthy();
    expect(screen.queryByRole('switch', { name: '다크 모드' })).toBeNull();
    expect(
      screen.queryByRole('navigation', { name: '미술관 메뉴' }),
    ).toBeNull();
    expect(screen.queryByRole('link', { name: '촉각 미술관 홈' })).toBeNull();
    expect(screen.queryByRole('contentinfo')).toBeNull();
  });

  it('미술관은 전용 홈·목록 링크만 제공하고 번호 조회 메뉴는 표시하지 않는다', () => {
    render(
      <MuseumShell>
        <main id="main-content">
          <h1>전시</h1>
        </main>
      </MuseumShell>,
    );
    expect(
      screen.getByRole('link', { name: '촉각 미술관 홈' }).getAttribute('href'),
    ).toBe('/tactilemuseum');
    expect(
      screen.getByRole('link', { name: '작품 둘러보기' }).getAttribute('href'),
    ).toBe('/tactilemuseum#collection');
    expect(screen.queryByRole('link', { name: '번호로 찾기' })).toBeNull();
  });
  function ModelPalette() {
    const colors = useContext(ViewerPaletteContext);
    return <span data-testid="palette">{colors?.['viewer-model']}</span>;
  }
  it('기본 베이지에서 고대비로 전환하며 서비스 테마와 저장값을 바꾸지 않는다', async () => {
    document.documentElement.dataset.theme = 'dark';
    localStorage.setItem('flickdone.theme', 'dark');
    const { container } = render(
      <MuseumShell>
        <main id="main-content">
          <h1>전시</h1>
          <ModelPalette />
        </main>
      </MuseumShell>,
    );
    expect(container.querySelector('[data-theme="museum"]')).toBeTruthy();
    const initialModelColor = screen.getByTestId('palette').textContent;
    const button = screen.getByRole('button', { name: '고대비' });
    fireEvent.click(button);
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(
      container.querySelector('[data-theme="museum-contrast"]'),
    ).toBeTruthy();
    expect(screen.getByTestId('palette').textContent).not.toBe(
      initialModelColor,
    );
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem('flickdone.theme')).toBe('dark');
    await expectNoAxeViolations();
    fireEvent.click(button);
    expect(container.querySelector('[data-theme="museum"]')).toBeTruthy();
    await expectNoAxeViolations();
    localStorage.clear();
    delete document.documentElement.dataset.theme;
  });
});
