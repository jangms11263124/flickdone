// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DemoSettings } from '../api/master-mode-api';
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
    expect(screen.getByText('켜짐')).toBeTruthy();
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
