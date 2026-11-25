// 메일 링크 token을 받는 화면(초대 수락 · 비밀번호 재설정) 시험이 같이 쓰는 도우미
import { cleanup } from '@testing-library/react';
import { vi } from 'vitest';

/** 메일 링크 · 주소창으로 이 주소를 연다 */
export function visit(path: string) {
  globalThis.history.replaceState(null, '', path);
}

/** 이 문서를 연 방식과 그때 주소(브라우저의 navigation 항목). 주지 않으면 시험 환경 그대로(항목 없음 → 새로고침 아님) */
export function openedBy(type: 'reload' | 'navigate', path: string) {
  // PerformanceEntry의 항목을 다 갖춘 navigation 항목이라 타입 단언 없이 넘긴다
  const entry = {
    type,
    name: new URL(path, globalThis.location.href).href,
    entryType: 'navigation',
    startTime: 0,
    duration: 0,
    toJSON: () => ({}),
  };
  vi.spyOn(performance, 'getEntriesByType').mockReturnValue([entry]);
}

/** 시험마다 화면 · 가짜 항목 · 보관한 token · 주소를 처음으로 되돌린다 */
export async function resetLinkTokenTest() {
  cleanup();
  // 화면을 떠나며 예약한 잊기(다음 차례)가 돌아, 다음 시험이 이 문서에서 받은 token을 물려받지 않게
  await new Promise((resolve) => setTimeout(resolve, 0));
  vi.restoreAllMocks();
  sessionStorage.clear();
  visit('/');
}
