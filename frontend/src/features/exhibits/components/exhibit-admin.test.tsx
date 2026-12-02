// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
  type BackendCall,
} from '@/lib/api/test-backend';
import { putToStorage } from '@/features/files/api/files-api';
import type { AdminExhibit } from '../api/exhibits-api';
import { ExhibitAdmin } from './exhibit-admin';

// 저장소 PUT은 XHR이라 fetch 가짜가 받지 못한다
vi.mock('@/features/files/api/files-api', () => ({
  putToStorage: vi.fn().mockResolvedValue(undefined),
}));

const LIST = 'GET /api/v1/admin/exhibits';
const CREATE = 'POST /api/v1/admin/exhibits';
const PATCH_1 = 'PATCH /api/v1/admin/exhibits/exh_1';
const AUDIO_URL_1 = 'POST /api/v1/admin/exhibits/exh_1/audio-url';
const COMPLETE_1 = 'POST /api/v1/admin/exhibits/exh_1/audio/complete';

const first: AdminExhibit = {
  exhibitId: 'exh_1',
  number: 3,
  title: '물레방아',
  artist: null,
  description: '나무로 만든 물레방아',
  hasAudio: false,
  hasImage: false,
  hasModel: false,
  quoteDefaults: null,
  rightsNote: null,
  rightsConfirmedAt: null,
  orderable: false,
  hidden: false,
  updatedAt: '2026-11-10T01:00:00.000Z',
};
const second: AdminExhibit = {
  ...first,
  exhibitId: 'exh_2',
  number: 20,
  title: '종이배',
  hasAudio: true,
  hidden: true,
};
const listOf = (items: AdminExhibit[]) => () => json(200, { items });
const bodyOf = (calls: BackendCall[], key: string) =>
  calls.find((c) => `${c.method} ${c.path}` === key)?.body;

beforeEach(() => setAccessToken('test-token'));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const row = async (name: string) =>
  (await screen.findByRole('rowheader', { name })).closest('tr')!;

async function openCreate() {
  fireEvent.click(await screen.findByRole('button', { name: '작품 등록' }));
  return screen.findByRole('dialog');
}
function fill(dialog: HTMLElement, values: Record<string, string>) {
  for (const [label, value] of Object.entries(values))
    fireEvent.change(within(dialog).getByLabelText(label), {
      target: { value },
    });
}
/** 실제처럼 줄의 음성 올리기 버튼을 누른 뒤 파일을 고른다 */
function chooseFile(file: File) {
  fireEvent.click(screen.getByRole('button', { name: '3번 음성 올리기' }));
  const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
  fireEvent.change(input, { target: { files: [file] } });
}
const mp3 = (size = 1000, type = 'audio/mpeg', name = 'guide.mp3') =>
  new File([new Uint8Array(size)], name, { type });

describe('ExhibitAdmin', () => {
  it('목록은 번호·제목·음성·공개 상태를 보인다', async () => {
    fakeBackend({ [LIST]: listOf([first, second]) });
    render(<ExhibitAdmin />);
    const one = await row('물레방아');
    expect(within(one).getByText('없음')).toBeTruthy();
    expect(within(one).getByText('공개')).toBeTruthy();
    expect(
      within(one).getByRole('button', { name: '3번 음성 올리기' }),
    ).toBeTruthy();
    const two = await row('종이배');
    expect(within(two).getByText('있음')).toBeTruthy();
    expect(within(two).getByText('숨김')).toBeTruthy();
    expect(
      within(two).getByRole('button', { name: '20번 다시 보이기' }),
    ).toBeTruthy();
    expect(screen.getByText('작품 2개')).toBeTruthy();
  });

  it('목록을 못 불러오면 다시 시도한다', async () => {
    let fail = true;
    const calls = fakeBackend({
      [LIST]: () =>
        fail ? apiError(500, 'INTERNAL') : json(200, { items: [] }),
    });
    render(<ExhibitAdmin />);
    expect(
      await screen.findByText('작품 목록을 불러오지 못했어요.'),
    ).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByText('아직 등록한 작품이 없어요.')).toBeTruthy();
    expect(countCalls(calls, LIST)).toBe(2);
  });

  it('작품을 등록하면 앞뒤 공백을 뺀 값으로 보내고 목록을 다시 부른다', async () => {
    const calls = fakeBackend({
      [LIST]: listOf([]),
      [CREATE]: () => json(201, first),
    });
    render(<ExhibitAdmin />);
    const dialog = await openCreate();
    fill(dialog, { '작품 번호': '003', 제목: ' 물레방아 ', 설명: ' 나무 ' });
    fireEvent.click(within(dialog).getByRole('button', { name: '등록' }));
    expect(
      await screen.findByText('3번 작품을 등록했어요. 음성을 올려주세요.'),
    ).toBeTruthy();
    expect(bodyOf(calls, CREATE)).toEqual({
      number: 3,
      title: '물레방아',
      description: '나무',
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(countCalls(calls, LIST)).toBe(2));
  });

  it('빈 칸·범위 밖 번호는 보내지 않고 첫 오류 칸으로 간다', async () => {
    const calls = fakeBackend({ [LIST]: listOf([]) });
    render(<ExhibitAdmin />);
    const dialog = await openCreate();
    fill(dialog, { '작품 번호': '10000' });
    fireEvent.click(within(dialog).getByRole('button', { name: '등록' }));
    expect(
      within(dialog).getByText('1부터 9999까지 숫자를 입력해주세요.'),
    ).toBeTruthy();
    expect(within(dialog).getByText('제목을 입력해주세요.')).toBeTruthy();
    expect(document.activeElement).toBe(
      within(dialog).getByLabelText('작품 번호'),
    );
    expect(countCalls(calls, CREATE)).toBe(0);
  });

  it('이미 쓰는 번호면 번호 칸에 알린다', async () => {
    fakeBackend({
      [LIST]: listOf([]),
      [CREATE]: () => apiError(409, 'EXHIBIT_NUMBER_TAKEN'),
    });
    render(<ExhibitAdmin />);
    const dialog = await openCreate();
    fill(dialog, { '작품 번호': '3', 제목: '물레방아', 설명: '나무' });
    fireEvent.click(within(dialog).getByRole('button', { name: '등록' }));
    expect(
      await within(dialog).findByText(
        '이미 쓰는 번호예요. 숨긴 작품의 번호도 쓸 수 없어요.',
      ),
    ).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('고치기는 바뀐 칸만 보낸다', async () => {
    const calls = fakeBackend({
      [LIST]: listOf([first]),
      [PATCH_1]: () => json(200, { ...first, title: '큰 물레방아' }),
    });
    render(<ExhibitAdmin />);
    fireEvent.click(await screen.findByRole('button', { name: '3번 고치기' }));
    const dialog = await screen.findByRole('dialog');
    fill(dialog, { 제목: '큰 물레방아' });
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    expect(await screen.findByText('3번 작품을 저장했어요.')).toBeTruthy();
    expect(bodyOf(calls, PATCH_1)).toEqual({ title: '큰 물레방아' });
  });

  it('숨기기는 hidden: true를 보내고 결과를 알린다', async () => {
    const calls = fakeBackend({
      [LIST]: listOf([first]),
      [PATCH_1]: () => json(200, { ...first, hidden: true }),
    });
    render(<ExhibitAdmin />);
    fireEvent.click(await screen.findByRole('button', { name: '3번 숨기기' }));
    expect(
      await screen.findByText(
        '3번을 숨겼어요. 방문자는 이 번호로 찾을 수 없어요.',
      ),
    ).toBeTruthy();
    expect(bodyOf(calls, PATCH_1)).toEqual({ hidden: true });
  });

  it('MP3를 고르면 주소 받기 → 저장소 PUT → 완료 순서로 올린다', async () => {
    const upload = {
      uploadKey: `exhibits/${'a'.repeat(32)}.mp3`,
      uploadUrl: 'https://storage.test/put',
      contentType: 'audio/mpeg',
      expiresAt: '2026-11-10T01:05:00.000Z',
    };
    const calls = fakeBackend({
      [LIST]: listOf([first]),
      [AUDIO_URL_1]: () => json(201, upload),
      [COMPLETE_1]: () => json(200, { ...first, hasAudio: true }),
    });
    render(<ExhibitAdmin />);
    await row('물레방아');
    const file = mp3(1234);
    chooseFile(file);
    expect(await screen.findByText('3번 음성을 올렸어요.')).toBeTruthy();
    expect(bodyOf(calls, AUDIO_URL_1)).toEqual({
      contentType: 'audio/mpeg',
      sizeBytes: 1234,
    });
    expect(vi.mocked(putToStorage)).toHaveBeenCalledWith(
      expect.objectContaining({ uploadUrl: upload.uploadUrl }),
      file,
    );
    expect(bodyOf(calls, COMPLETE_1)).toEqual({ uploadKey: upload.uploadKey });
  });

  it.each([
    [mp3(1000, 'audio/wav', 'guide.wav'), 'MP3 파일만 올릴 수 있어요.'],
    [mp3(20 * 1024 * 1024 + 1), '20MB 이하 MP3만 올릴 수 있어요.'],
  ])(
    'MP3가 아니거나 20MB를 넘으면 보내지 않는다 (%#)',
    async (file, message) => {
      const calls = fakeBackend({ [LIST]: listOf([first]) });
      render(<ExhibitAdmin />);
      await row('물레방아');
      chooseFile(file);
      expect(screen.getByRole('alert').textContent).toBe(message);
      expect(countCalls(calls, AUDIO_URL_1)).toBe(0);
    },
  );

  it('이름만 .mp3이고 형식이 비어 있는 파일도 MP3로 본다', async () => {
    const calls = fakeBackend({
      [LIST]: listOf([first]),
      [AUDIO_URL_1]: () => apiError(503, 'STORAGE_UNAVAILABLE'),
    });
    render(<ExhibitAdmin />);
    await row('물레방아');
    chooseFile(mp3(10, ''));
    expect(
      await screen.findByText('음성을 올리지 못했어요. 다시 시도해주세요.'),
    ).toBeTruthy();
    expect(countCalls(calls, AUDIO_URL_1)).toBe(1);
  });
});
