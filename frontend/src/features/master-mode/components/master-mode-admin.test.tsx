// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DFM_CHECK_CHANGED, type DemoSettings } from '../api/master-mode-api';
import { MasterModeAdmin } from './master-mode-admin';

const api = vi.hoisted(() => ({
  fetchDemoSettings: vi.fn(),
  updateDemoSettings: vi.fn(),
  reanalyzeDemoModel: vi.fn(),
  requestDemoModelUpload: vi.fn(),
  completeDemoModel: vi.fn(),
}));
vi.mock('../api/master-mode-api', async (original) => ({
  ...(await original<typeof import('../api/master-mode-api')>()),
  ...api,
}));

const settings = (patch: Partial<DemoSettings> = {}): DemoSettings => ({
  enabled: false,
  dfmCheckEnabled: true,
  delaySeconds: 20,
  subjectKo: '고양이 택시',
  customers: [{ email: 'a@example.test', name: '시연 고객' }],
  model: {
    fileName: 'cat.stl',
    bboxMm: { x: 70, y: 38, z: 47.7 },
    triangleCount: 12,
    analysisStatus: 'SUCCEEDED',
  },
  blockers: [],
  updatedAt: '2026-11-20T00:00:00.000Z',
  ...patch,
});

describe('마스터 모드 켜기 · 끄기 스위치', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(cleanup);

  it('스위치를 누르면 켜고, 켜짐으로 바뀐다', async () => {
    api.fetchDemoSettings.mockResolvedValue(settings());
    api.updateDemoSettings.mockResolvedValue(settings({ enabled: true }));
    render(<MasterModeAdmin />);
    const toggle = await screen.findByRole('switch', { name: '마스터 모드' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText('꺼짐')).toBeTruthy();
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(toggle.getAttribute('aria-checked')).toBe('true'),
    );
    expect(api.updateDemoSettings).toHaveBeenCalledWith({ enabled: true });
    // 마스터 모드와 DFM 검증 스위치 둘 다 켜짐
    expect(screen.getAllByText('켜짐')).toHaveLength(2);
  });

  it('켤 수 없는 까닭이 있으면 꺼진 스위치를 누를 수 없다', async () => {
    api.fetchDemoSettings.mockResolvedValue(
      settings({ blockers: ['ANALYZING'] }),
    );
    render(<MasterModeAdmin />);
    const toggle = await screen.findByRole('switch', { name: '마스터 모드' });
    expect((toggle as HTMLButtonElement).disabled).toBe(true);
  });

  it('켜져 있으면 언제든 끌 수 있다', async () => {
    api.fetchDemoSettings.mockResolvedValue(
      settings({ enabled: true, blockers: ['ANALYZING'] }),
    );
    api.updateDemoSettings.mockResolvedValue(settings({ enabled: false }));
    render(<MasterModeAdmin />);
    const toggle = await screen.findByRole('switch', { name: '마스터 모드' });
    expect((toggle as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(api.updateDemoSettings).toHaveBeenCalledWith({ enabled: false }),
    );
  });

  it('켜져 있는데 옛 분석(분석기 버전 변경 · 화면용 미리보기 없음)이면 경고하고, 다시 분석을 요청한다', async () => {
    api.fetchDemoSettings.mockResolvedValue(
      settings({ enabled: true, blockers: ['ANALYSIS_OUTDATED'] }),
    );
    api.reanalyzeDemoModel.mockResolvedValue(
      settings({
        enabled: true,
        blockers: ['ANALYZING'],
        model: { ...settings().model!, analysisStatus: 'QUEUED' },
      }),
    );
    render(<MasterModeAdmin />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('평소대로 만들어요');
    expect(alert.textContent).toContain(
      '분석기 버전이 바뀌었거나 화면용 미리보기가 없는 옛 분석이에요.',
    );
    expect(screen.getByText('다시 분석 필요')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '다시 분석' }));
    await waitFor(() => expect(api.reanalyzeDemoModel).toHaveBeenCalled());
    expect(await screen.findByText('분석 대기')).toBeTruthy();
  });
});

describe('DFM 검증 스위치', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(cleanup);

  it('시연 준비가 덜 됐어도 DFM 검증만 끌 수 있고, 생략 중 표시가 붙는다', async () => {
    api.fetchDemoSettings.mockResolvedValue(
      settings({ model: null, blockers: ['NO_MODEL'] }),
    );
    api.updateDemoSettings.mockResolvedValue(
      settings({ model: null, blockers: ['NO_MODEL'], dfmCheckEnabled: false }),
    );
    render(<MasterModeAdmin />);
    const dfm = await screen.findByRole('switch', { name: 'DFM 검증' });
    expect(dfm.getAttribute('aria-checked')).toBe('true');
    expect((dfm as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText('검사 생략 중')).toBeNull();
    const changed = vi.fn();
    globalThis.addEventListener(DFM_CHECK_CHANGED, changed);
    fireEvent.click(dfm);
    // 끄기는 한 번 묻는다
    const dialog = await screen.findByRole('dialog', {
      name: 'DFM 검증을 끌까요?',
    });
    expect(dialog.textContent).toContain('프린터보다 큰 품목도');
    expect(api.updateDemoSettings).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '끄기' }));
    await waitFor(() => expect(dfm.getAttribute('aria-checked')).toBe('false'));
    // 마스터 모드 켜짐은 보내지 않는다
    expect(api.updateDemoSettings).toHaveBeenCalledWith({
      dfmCheckEnabled: false,
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(changed).toHaveBeenCalledTimes(1);
    globalThis.removeEventListener(DFM_CHECK_CHANGED, changed);
    expect(screen.getByText('검사 생략 중')).toBeTruthy();
    expect(screen.getByText(/제작 검사 6개가 통과로 보이고/)).toBeTruthy();
    expect(screen.getByText(/DFM 검증을 껐어요/)).toBeTruthy();
  });

  it('끄기 확인 창에서 취소하면 아무것도 보내지 않는다', async () => {
    api.fetchDemoSettings.mockResolvedValue(settings());
    render(<MasterModeAdmin />);
    const dfm = await screen.findByRole('switch', { name: 'DFM 검증' });
    fireEvent.click(dfm);
    await screen.findByRole('dialog', { name: 'DFM 검증을 끌까요?' });
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.updateDemoSettings).not.toHaveBeenCalled();
    expect(dfm.getAttribute('aria-checked')).toBe('true');
  });

  it('꺼져 있으면 다시 켤 수 있다', async () => {
    api.fetchDemoSettings.mockResolvedValue(
      settings({ dfmCheckEnabled: false }),
    );
    api.updateDemoSettings.mockResolvedValue(settings());
    render(<MasterModeAdmin />);
    const dfm = await screen.findByRole('switch', { name: 'DFM 검증' });
    expect(dfm.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(dfm);
    await waitFor(() =>
      expect(api.updateDemoSettings).toHaveBeenCalledWith({
        dfmCheckEnabled: true,
      }),
    );
    expect(await screen.findByText(/DFM 검증을 켰어요/)).toBeTruthy();
  });
});
