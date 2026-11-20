'use client';

import { useEffect } from 'react';
import { AddressBookCard } from '@/features/addresses/components/address-book-card';
import {
  refreshSessionUser,
  useSessionStore,
} from '@/features/auth/stores/session-store';
import { PasswordCard } from './password-card';
import { ProfileCard } from './profile-card';
import { WithdrawDialog } from './withdraw-dialog';

/**
 * 내 정보 · 탈퇴 (`/me`, docs/screens.md 3장, P1). 와이어프레임에 없는 화면이라 고객 화면 틀(docs/ui-rules.md)로 만든다.
 * 고객 헤더의 계정(이메일)을 눌러 들어온다. 로그인 때 받은 정보(GET /me)를 바로 보이고, 열 때 한 번 더 받아 맞춘다.
 * 기본 정보(고치기로 바꿈)와 비밀번호(재설정 메일로 바꿈)는 바꾸는 방법이 달라 카드를 나눈다.
 * 배송지 카드는 주문할 때 꺼내 쓸 배송지를 저장해 둔다(GET /me/addresses).
 * 탈퇴는 덜 눈에 띄는 글자 버튼으로 두고, 위험 버튼은 확인 대화상자 안에만 둔다 (docs/ui-rules.md 2.12, docs/screens.md 5장 69번)
 */
export function MyAccount() {
  // RequireAuth 안이라 로그인한 고객이다
  const user = useSessionStore((state) => state.user);

  useEffect(() => {
    const controller = new AbortController();
    void refreshSessionUser(controller.signal);
    return () => controller.abort();
  }, []);

  if (!user) return null;
  return (
    // 짧은 폼이라 640px로 묶고 가운데 둔다. 넓은 화면에서 한쪽이 비어 보이지 않게 (docs/ui-rules.md 3.6)
    <div className="mx-auto grid w-full max-w-160 gap-6 py-6 md:py-8">
      <h1 className="text-page">내 정보</h1>
      {/* 탈퇴하기는 카드 아래 오른쪽 끝. 누르면 대화상자에서 한 번 더 확인하므로 고치는 중에도 둔다 */}
      <div className="grid gap-3">
        <ProfileCard user={user} />
        <AddressBookCard />
        <PasswordCard email={user.email} />
        <WithdrawDialog email={user.email} />
      </div>
    </div>
  );
}
