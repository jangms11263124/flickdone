// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  setUploadUnit,
  useUploadUnit,
  useUploadUnitStore,
} from './upload-unit-store';

beforeEach(() => {
  localStorage.clear();
  useUploadUnitStore.setState({ unit: 'MM' });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('처음에는 mm를 쓰고, 새 화면에서는 저장된 inch를 복원한다', () => {
  const first = renderHook(useUploadUnit);
  expect(first.result.current).toBe('MM');
  first.unmount();
  setUploadUnit('INCH');
  useUploadUnitStore.setState({ unit: 'MM' });
  expect(renderHook(useUploadUnit).result.current).toBe('INCH');
});

it('저장된 값이 단위가 아니면 기본값을 쓴다', () => {
  localStorage.setItem('flickdone-upload-unit', 'invalid');
  expect(renderHook(useUploadUnit).result.current).toBe('MM');
});

it('저장소가 차단되어도 현재 단위는 바꿀 수 있다', () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('blocked', 'SecurityError');
  });
  setUploadUnit('INCH');
  expect(useUploadUnitStore.getState().unit).toBe('INCH');
});
