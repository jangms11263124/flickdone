import { useEffect, useSyncExternalStore } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  dropStaleLinkToken,
  keepLinkToken,
  readLinkToken,
  reloadedHere,
  removeTokenFromAddress,
  subscribeLinkToken,
  type LinkTokenName,
} from '../utils/link-token';

// 화면을 떠난 뒤 token을 잊는 예약. 개발 모드가 효과를 껐다 바로 다시 켜는 사이(StrictMode)에는 잊지 않게 다음 차례로 미룬다
const leaving = new Map<LinkTokenName, ReturnType<typeof setTimeout>>();

const serverToken = () => undefined;

/**
 * 메일 링크(`?token=`)의 token. 주소창 · 방문 기록에 남지 않게 처음 읽을 때 이 탭에 옮기고 주소에서 뺀다(link-token).
 * - 같은 화면을 새로고침하면 주소에 token이 없으므로 이 탭에 둔 것을 읽어 같은 화면을 이어 간다
 * - 주소창에 쳐서 새로 들어오면 앞에서 둔 token을 쓰지 않고 지운다. 공용 PC에서 앞사람이 링크를 연 탭에
 *   다음 사람이 `/password-reset`만 쳐도 앞사람 계정의 새 비밀번호 화면이 열리지 않게 한다
 * - 앱 안에서 다른 화면으로 떠나면 잊는다. 나중에 같은 화면을 열면 처음부터다(새로고침 · 탭 닫기에는 정리가 돌지 않는다)
 * - token이 undefined면 주소에 token이 없고 이 탭은 아직 읽기 전이다(서버 · 첫 그리기). 서버에서 그린 화면과 같게 둔다
 *
 * forget은 이 token을 더 쓰지 않을 때 부른다(쓸 수 없는 링크에서 '메일 다시 받기'). 주소가 그대로라 화면이 저절로 바뀌지 않는다
 */
export function useLinkToken(name: LinkTokenName) {
  const urlToken = useSearchParams().get('token') || null;
  const kept = useSyncExternalStore<string | null | undefined>(
    subscribeLinkToken,
    () => readLinkToken(name, reloadedHere()),
    serverToken,
  );

  useEffect(() => {
    if (!urlToken) {
      // 새로 들어온 진입이면 앞에서 적어 둔 token을 지운다(이 문서에서 받은 token은 둔다)
      if (!reloadedHere()) dropStaleLinkToken(name);
      return;
    }
    keepLinkToken(name, urlToken);
    // 같은 차례의 효과가 모두 돈 뒤(Next가 주소 바꾸기를 받을 준비를 마친 뒤) 뺀다
    const timer = setTimeout(removeTokenFromAddress, 0);
    return () => clearTimeout(timer);
  }, [name, urlToken]);

  useEffect(() => {
    clearTimeout(leaving.get(name));
    return () => {
      leaving.set(
        name,
        setTimeout(() => keepLinkToken(name, null), 0),
      );
    };
  }, [name]);

  return {
    token: urlToken ?? kept,
    forget: () => keepLinkToken(name, null),
  };
}
