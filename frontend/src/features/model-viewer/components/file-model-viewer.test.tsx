// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { BufferGeometry } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
} from '@/lib/api/test-backend';
import {
  startSession,
  useSessionStore,
} from '@/features/auth/stores/session-store';
import {
  previewAnalysis,
  previewDownload,
  previewFile,
} from '../utils/test-preview';
import { FileModelViewer } from './file-model-viewer';

const { parseModel } = vi.hoisted(() => ({ parseModel: vi.fn() }));
vi.mock('../utils/parse-model', () => ({ parseModel }));
vi.mock('next/dynamic', () => ({
  default: () =>
    function Scene() {
      return <div data-testid="scene" />;
    },
}));
const props = {
  file: { fileId: 'fil_1', name: 'part.obj' },
  enabled: true,
  scopeKey: 'guest',
  analysis: previewAnalysis,
};
const URL_REQUEST = 'GET /api/v1/files/fil_1/download-url';
const routes = () => ({
  'GET /api/v1/files/fil_1': () => json(200, previewFile),
  [URL_REQUEST]: () => json(200, previewDownload()),
  'GET /preview': () => new Response(new Uint8Array([1, 2, 3])),
});
beforeEach(() => {
  setAccessToken(null);
  parseModel.mockReset();
  parseModel.mockImplementation(async () => ({
    geometry: new BufferGeometry(),
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('파일 API와 실제 뷰어 로딩 연결', () => {
  it.each(['ORIGINAL', 'PREVIEW'] as const)(
    '모델 제작 결과의 %s STL에 서버가 지정한 Z-up 보정을 전달한다',
    async (source) => {
      fakeBackend({
        ...routes(),
        'GET /api/v1/files/fil_1': () =>
          json(200, { ...previewFile, format: 'STL' }),
        [URL_REQUEST]: () =>
          json(200, { ...previewDownload(source), upAxis: 'Z' }),
      });
      render(<FileModelViewer {...props} />);
      await screen.findByTestId('scene');
      expect(parseModel).toHaveBeenCalledWith(
        expect.any(ArrayBuffer),
        'stl',
        'Z',
      );
    },
  );

  it.each(['PREVIEW', 'ORIGINAL'] as const)(
    '%s의 실제 형식으로 로더를 고르고 원본 단위와 mm 측정을 섞지 않는다',
    async (source) => {
      const calls = fakeBackend({
        ...routes(),
        'GET /api/v1/files/fil_1': () =>
          json(200, { ...previewFile, sizeBytes: 10 * 1024 * 1024 }),
        [URL_REQUEST]: () => json(200, previewDownload(source)),
      });
      render(<FileModelViewer {...props} />);
      await screen.findByTestId('scene');
      expect(parseModel).toHaveBeenCalledWith(
        expect.any(ArrayBuffer),
        source === 'PREVIEW' ? 'stl' : 'obj',
      );
      expect(screen.getByText('원본 파일 단위: inch')).toBeTruthy();
      expect(screen.queryByText(/50.8 ×/)).toBeNull(); // 주변 견적 화면의 Measurements에서 한 번 표시
      const request = calls.find((call) => call.path.includes('download-url'))!;
      expect(request.path).toBe(
        '/api/v1/files/fil_1/download-url?purpose=PREVIEW',
      );
      expect(request.credentials).toBe('same-origin');
      expect(request.headers.get('X-Requested-With')).toBe('XMLHttpRequest');
      expect(request.headers.has('Authorization')).toBe(false);
      const storage = calls.find((call) => call.path === '/preview')!;
      expect(storage.credentials).toBe('omit');
      expect(storage.headers.has('Authorization')).toBe(false);
    },
  );

  it('분석 중에도 10MiB 초과 원본을 열고 서버 미리보기가 생기면 전환한다', async () => {
    let source: 'ORIGINAL' | 'PREVIEW' = 'ORIGINAL';
    const calls = fakeBackend({
      ...routes(),
      'GET /api/v1/files/fil_1': () =>
        json(200, { ...previewFile, sizeBytes: 10 * 1024 * 1024 + 1 }),
      [URL_REQUEST]: () => json(200, previewDownload(source)),
    });
    const view = render(
      <FileModelViewer
        {...props}
        analysis={{ ...previewAnalysis, status: 'RUNNING', bboxMm: null }}
      />,
    );
    await screen.findByTestId('scene');
    expect(countCalls(calls, 'GET /preview')).toBe(1);
    expect(parseModel).toHaveBeenCalledWith(expect.any(ArrayBuffer), 'obj');

    source = 'PREVIEW';
    view.rerender(<FileModelViewer {...props} />);
    await screen.findByTestId('scene');
    expect(countCalls(calls, URL_REQUEST)).toBe(2);
    expect(countCalls(calls, 'GET /preview')).toBe(2);
    expect(parseModel).toHaveBeenLastCalledWith(expect.any(ArrayBuffer), 'stl');
  });

  it('파일 자체가 준비 중이면 기존 대기 문구를 표시한다', async () => {
    const calls = fakeBackend({
      ...routes(),
      'GET /api/v1/files/fil_1': () =>
        json(200, { ...previewFile, status: 'UPLOADING' }),
    });
    render(<FileModelViewer {...props} analysis={undefined} />);
    await screen.findByText('파일이 준비되면 미리보기를 보여드릴게요.');
    expect(countCalls(calls, URL_REQUEST)).toBe(0);
  });

  it('파일 없음·인증 복원 중·접근 거절 상태에서 서명 주소를 요청하지 않는다', () => {
    const calls = fakeBackend(routes());
    const view = render(<FileModelViewer {...props} file={null} />);
    expect(screen.getByText('미리 볼 파일을 선택해주세요.')).toBeTruthy();
    view.rerender(<FileModelViewer {...props} enabled={false} />);
    expect(screen.getByText('로그인 상태를 확인하고 있어요.')).toBeTruthy();
    view.rerender(<FileModelViewer {...props} inaccessible />);
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(calls).toHaveLength(0);
  });

  it('저장소의 403에는 주소를 한 번만 자동 재발급하고, 이후 수동 재시도 때 새 주소를 받는다', async () => {
    let rejected = true;
    const calls = fakeBackend({
      ...routes(),
      'GET /preview': () =>
        rejected
          ? new Response(null, { status: 403 })
          : new Response(new Uint8Array([1])),
    });
    render(<FileModelViewer {...props} />);
    await waitFor(() => expect(countCalls(calls, URL_REQUEST)).toBe(2));
    const retry = await screen.findByRole('button', { name: '다시 불러오기' });
    await act(async () => {});
    expect(countCalls(calls, URL_REQUEST)).toBe(2);
    rejected = false;
    fireEvent.click(retry);
    await screen.findByTestId('scene');
    expect(countCalls(calls, URL_REQUEST)).toBe(3);
  });

  it('잘못된 메시에는 URL을 자동 재발급하지 않는다', async () => {
    parseModel.mockRejectedValue(new Error('INVALID_MODEL'));
    const calls = fakeBackend(routes());
    render(<FileModelViewer {...props} />);
    await screen.findByRole('button', { name: '다시 불러오기' });
    expect(countCalls(calls, URL_REQUEST)).toBe(1);
  });

  it.each([403, 404, 410, 503])(
    '파일 API %i 응답은 모델을 숨기고 오류를 안내한다',
    async (status) => {
      const calls = fakeBackend({
        ...routes(),
        'GET /api/v1/files/fil_1': () =>
          apiError(status, status === 410 ? 'FILE_DELETED' : 'NOT_FOUND'),
      });
      render(<FileModelViewer {...props} />);
      await screen.findByRole('alert');
      expect(screen.queryByTestId('scene')).toBeNull();
      expect(countCalls(calls, URL_REQUEST)).toBe(0);
      expect(
        screen.queryByRole('button', { name: '다시 불러오기' }) !== null,
      ).toBe(status === 503);
    },
  );

  it.each([
    [
      409,
      'PREVIEW_UNAVAILABLE',
      'status',
      '이 파일은 3D 미리보기 없이 진행해요.',
      false,
    ],
    [
      503,
      'STORAGE_UNAVAILABLE',
      'alert',
      '미리보기를 불러오지 못했어요.',
      true,
    ],
  ] as const)(
    '미리보기 주소 %i %s는 %s로 안내하고, 다시 불러오기는 다시 받아 달라질 수 있을 때만 둔다',
    async (status, code, role, message, retryable) => {
      fakeBackend({
        ...routes(),
        [URL_REQUEST]: () => apiError(status, code),
      });
      render(<FileModelViewer {...props} />);
      // 미리보기가 없는 파일은 실패가 아니라 정해진 상태라 화면 읽기에 끼어들지 않는다 (docs/ui-rules.md 10.4)
      const notice = (await screen.findByText(message)).closest('[role]');
      expect(notice?.getAttribute('role')).toBe(role);
      expect(screen.queryByTestId('scene')).toBeNull();
      expect(
        screen.queryByRole('button', { name: '다시 불러오기' }) !== null,
      ).toBe(retryable);
    },
  );

  it.each([
    // 다시 분석할 수 있으면 아래에 '다시 분석', 하루 3번을 다 썼으면 아래가 내일 다시 하라고 안내한다
    ['ANALYSIS_FAILED', true, '다시 분석하면 미리보기를 볼 수 있어요.'],
    ['ANALYSIS_FAILED', false, '다시 분석하면 미리보기를 볼 수 있어요.'],
    // 다시 분석해도 같은 실패(검토로 진행)
    ['COMPLEX_MODEL', false, '이 파일은 3D 미리보기 없이 진행해요.'],
  ] as const)(
    '미리보기가 없는 파일의 분석 안내가 %s(다시 분석 %s)면 그에 맞춰 알린다',
    async (code, canRetry, message) => {
      fakeBackend({
        ...routes(),
        [URL_REQUEST]: () => apiError(409, 'PREVIEW_UNAVAILABLE'),
      });
      render(
        <FileModelViewer
          {...props}
          analysis={{
            ...previewAnalysis,
            status: 'FAILED',
            failureReason: 'WORKER_ERROR',
            computable: false,
            notice: { code, message: '분석 안내' },
            canRetry,
          }}
          reanalyze={{
            pending: false,
            error: null,
            onReanalyze: () => Promise.resolve(true),
          }}
        />,
      );
      expect(await screen.findByText(message)).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(
        screen.queryByRole('button', { name: '다시 불러오기' }),
      ).toBeNull();
      expect(screen.queryByRole('button', { name: '다시 분석' }) !== null).toBe(
        canRetry,
      );
    },
  );

  it('삭제 상태와 읽을 수 없는 파일은 저장소 URL을 받지 않는다', async () => {
    const calls = fakeBackend({
      ...routes(),
      'GET /api/v1/files/fil_1': () =>
        json(200, { ...previewFile, deletedAt: '2026-11-05T00:00:00Z' }),
    });
    render(<FileModelViewer {...props} />);
    await screen.findByText(/삭제된 파일이에요\./);
    expect(countCalls(calls, URL_REQUEST)).toBe(0);
  });

  it('계산 불가여도 원본 미리보기와 수리 실패 안내를 유지한다', async () => {
    fakeBackend(routes());
    render(
      <FileModelViewer
        {...props}
        analysis={{
          ...previewAnalysis,
          computable: false,
          repairStatus: 'FAILED',
          notice: {
            code: 'REPAIR_FAILED',
            message: '자동 견적이 어려운 형상이에요. 검토를 요청해주세요.',
          },
        }}
      />,
    );
    await screen.findByTestId('scene');
    expect(screen.getByText(/자동 견적이 어려운 형상이에요\./)).toBeTruthy();
  });

  it('분석 조회에 실패하면 미리보기 대신 분석 조회를 다시 시도할 수 있다', () => {
    const calls = fakeBackend(routes());
    const retry = vi.fn();
    render(
      <FileModelViewer
        {...props}
        analysis={undefined}
        analysisUnavailable
        onRetryAnalysis={retry}
      />,
    );
    expect(screen.getByRole('alert').textContent).toContain(
      '분석 정보를 불러오지 못했어요.',
    );
    expect(countCalls(calls, URL_REQUEST)).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it('분석 응답 전부터 원본을 열고 대기·실행 중에도 모델을 유지하다 완료 후 서버 미리보기를 확인한다', async () => {
    let source: 'ORIGINAL' | 'PREVIEW' = 'ORIGINAL';
    const calls = fakeBackend({
      ...routes(),
      [URL_REQUEST]: () => json(200, previewDownload(source)),
    });
    const view = render(<FileModelViewer {...props} analysis={undefined} />);
    await screen.findByTestId('scene');
    expect(parseModel).toHaveBeenCalledExactlyOnceWith(
      expect.any(ArrayBuffer),
      'obj',
    );
    view.rerender(
      <FileModelViewer
        {...props}
        analysis={{ ...previewAnalysis, status: 'QUEUED', bboxMm: null }}
      />,
    );
    expect(screen.getByTestId('scene')).toBeTruthy();
    view.rerender(
      <FileModelViewer
        {...props}
        analysis={{
          ...previewAnalysis,
          status: 'RUNNING',
          bboxMm: null,
          computable: false,
          notice: { code: 'SLOW', message: '평소보다 오래 걸리고 있어요.' },
        }}
      />,
    );
    expect(screen.getByTestId('scene')).toBeTruthy();
    expect(screen.getByText('평소보다 오래 걸리고 있어요.')).toBeTruthy();
    expect(countCalls(calls, URL_REQUEST)).toBe(1);
    source = 'PREVIEW';
    view.rerender(<FileModelViewer {...props} />);
    await screen.findByTestId('scene');
    expect(parseModel).toHaveBeenNthCalledWith(
      2,
      expect.any(ArrayBuffer),
      'stl',
    );
    expect(countCalls(calls, URL_REQUEST)).toBe(2);
  });

  it('일반 분석 실패는 원본 뷰어와 함께 기존 안내를 표시한다', async () => {
    fakeBackend({
      ...routes(),
      [URL_REQUEST]: () => json(200, previewDownload('ORIGINAL')),
    });
    render(
      <FileModelViewer
        {...props}
        analysis={{
          ...previewAnalysis,
          status: 'FAILED',
          failureReason: 'WORKER_ERROR',
          computable: false,
          notice: { code: 'ANALYSIS_FAILED', message: '분석하지 못했어요.' },
          canRetry: true,
        }}
      />,
    );
    await screen.findByTestId('scene');
    expect(parseModel).toHaveBeenCalledExactlyOnceWith(
      expect.any(ArrayBuffer),
      'obj',
    );
    expect(screen.getByText('분석하지 못했어요.')).toBeTruthy();
    // 다시 분석을 넘기지 않은 화면에는 버튼을 두지 않는다
    expect(screen.queryByRole('button', { name: '다시 분석' })).toBeNull();
  });

  it('다시 분석할 수 있던 실패인데 canRetry가 꺼지면(하루 3번) 한도 안내로 바꾼다', async () => {
    fakeBackend({
      ...routes(),
      [URL_REQUEST]: () => json(200, previewDownload('ORIGINAL')),
    });
    render(
      <FileModelViewer
        {...props}
        analysis={{
          ...previewAnalysis,
          status: 'FAILED',
          failureReason: 'QUEUE_TIMEOUT',
          computable: false,
          notice: { code: 'ANALYSIS_FAILED', message: '분석하지 못했어요.' },
          canRetry: false,
        }}
        reanalyze={{
          pending: false,
          error: null,
          onReanalyze: () => Promise.resolve(true),
        }}
      />,
    );
    await screen.findByTestId('scene');
    expect(screen.getByRole('status').textContent).toContain(
      '오늘은 더 분석할 수 없어요.',
    );
    expect(screen.queryByText('분석하지 못했어요.')).toBeNull();
    expect(screen.queryByRole('button', { name: '다시 분석' })).toBeNull();
  });

  it('PARSE_ERROR는 원본 주소를 요청하지 않고 교체 안내를 표시한다', () => {
    const calls = fakeBackend(routes());
    render(
      <FileModelViewer
        {...props}
        analysis={{
          ...previewAnalysis,
          status: 'FAILED',
          failureReason: 'PARSE_ERROR',
        }}
      />,
    );
    expect(screen.getByRole('alert').textContent).toContain(
      '파일을 읽지 못했어요.',
    );
    expect(countCalls(calls, URL_REQUEST)).toBe(0);
  });

  it('비회원 견적을 로그인하며 가져온 뒤 이전 메시를 정리하고 회원 토큰으로 다시 조회한다', async () => {
    let claimed = false;
    const mesh = new BufferGeometry();
    const dispose = vi.spyOn(mesh, 'dispose');
    parseModel.mockResolvedValueOnce({ geometry: mesh });
    const user = {
      publicId: 'usr_1',
      email: 'test@example.test',
      role: 'CUSTOMER' as const,
      name: null,
      phone: null,
    };
    useSessionStore.setState({ status: 'guest', user: null });
    function Connected() {
      const status = useSessionStore((state) => state.status);
      const owner = useSessionStore((state) => state.user?.publicId);
      return (
        <FileModelViewer {...props} scopeKey={`${status}:${owner ?? ''}`} />
      );
    }
    const calls = fakeBackend({
      ...routes(),
      'POST /api/v1/guest-session/claim': () => {
        claimed = true;
        return json(200, { quoteNos: ['Q-1'] });
      },
      'GET /api/v1/me': () => json(200, user),
      'GET /api/v1/files/fil_1': (call) =>
        call.headers.has('Authorization') && !claimed
          ? apiError(404, 'NOT_FOUND')
          : json(200, previewFile),
    });
    render(<Connected />);
    await screen.findByTestId('scene');
    await act(async () => {
      await startSession('member-token', 'Q-1');
    });
    await waitFor(() => expect(parseModel).toHaveBeenCalledTimes(2));
    expect(dispose).toHaveBeenCalledOnce();
    expect(claimed).toBe(true);
    const queries = calls.filter((call) => call.path.includes('download-url'));
    expect(queries[0].headers.has('Authorization')).toBe(false);
    expect(queries[1].headers.get('Authorization')).toBe('Bearer member-token');
    expect(queries[1].credentials).toBe('same-origin');
  });
});

describe('읽지 못한 파일 바꾸기 (S15P31D110-345)', () => {
  const failed = {
    ...previewAnalysis,
    status: 'FAILED' as const,
    failureReason: 'PARSE_ERROR' as const,
    notice: null,
  };

  it('replace가 있으면 문제 · 까닭 · 다른 파일로 바꾸기를 한자리에 둔다', () => {
    fakeBackend(routes());
    const onReplace = vi.fn();
    render(
      <FileModelViewer {...props} analysis={failed} replace={{ onReplace }} />,
    );
    expect(screen.getByRole('alert').textContent).toContain(
      '파일을 읽지 못했어요',
    );
    expect(screen.getByText(/STL · OBJ 형식이 아니에요/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '다른 파일로 바꾸기' }));
    expect(onReplace).toHaveBeenCalledTimes(1);
  });

  it('replace가 없으면(운영자 화면) 전처럼 안내만 둔다', () => {
    fakeBackend(routes());
    render(<FileModelViewer {...props} analysis={failed} />);
    expect(screen.getByText(/다른 파일을 올려주세요/)).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: '다른 파일로 바꾸기' }),
    ).toBeNull();
  });
});
