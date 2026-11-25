'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useSessionStore } from '@/features/auth/stores/session-store';
import { DFM_CHECK_CHANGED, fetchDfmCheck } from '../api/master-mode-api';

/**
 * 백오피스 모든 화면 위의 'DFM 검증 꺼짐' 알림 (MR !480 리뷰).
 * 시연 뒤 다시 켜는 것을 잊지 않게, 꺼져 있는 동안 운영자 · 관리자가 매일 보는 화면에 계속 보인다.
 * 화면을 옮길 때와 관리자가 스위치를 바꿨을 때 다시 읽는다. 읽지 못하면 아무것도 보이지 않는다(업무 화면을 막지 않음)
 */
export function DfmCheckBanner() {
  const pathname = usePathname();
  const isAdmin = useSessionStore((state) => state.user?.role === 'ADMIN');
  const [off, setOff] = useState(false);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const changed = () => setVersion((v) => v + 1);
    globalThis.addEventListener(DFM_CHECK_CHANGED, changed);
    return () => globalThis.removeEventListener(DFM_CHECK_CHANGED, changed);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchDfmCheck(controller.signal).then(
      (status) => {
        if (!controller.signal.aborted) setOff(!status.dfmCheckEnabled);
      },
      () => {
        // 상태를 모르면 알리지 않는다
      },
    );
    return () => controller.abort();
  }, [pathname, version]);

  if (!off) return null;
  return (
    <output className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-warning/30 bg-warning-bg px-4 py-2 text-label text-warning md:px-8">
      <span className="font-semibold">DFM 검증이 꺼져 있어요.</span>
      <span>
        새 견적의 제작 검사가 모두 통과로 보이고 경고 · 동의 · 제작 검사 실패
        검토가 생기지 않아요.
      </span>
      {isAdmin && (
        <Link
          href="/backoffice/mastermode"
          className="font-semibold underline underline-offset-2"
        >
          마스터 모드에서 켜기
        </Link>
      )}
    </output>
  );
}
