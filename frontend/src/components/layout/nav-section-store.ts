import { useEffect, useLayoutEffect } from 'react';
import { create } from 'zustand';
import {
  customerNavSection,
  navDecidedByPage,
  type CustomerNavItem,
} from './customer-nav';

type NavSection = CustomerNavItem['key'];

const useNavSectionStore = create<{
  /** 주소만으로 메뉴를 정할 수 없는 화면(navDecidedByPage)이 정한 메뉴. 정하기 전(불러오는 중)이면 null */
  decided: NavSection | null;
  /** 헤더가 마지막으로 강조한 메뉴 */
  shown: NavSection | null;
}>(() => ({ decided: null, shown: null }));

/**
 * 헤더가 강조할 메뉴. 주소로 정해지면 주소대로, 견적서처럼 화면이 정하면 그 메뉴.
 * 화면이 정하기 전(불러오는 중)에는 직전 강조를 그대로 두어 다른 메뉴로 잠깐 바뀌었다 돌아오지 않게 한다
 */
export function useCurrentNavSection(pathname: string): NavSection | null {
  const decided = useNavSectionStore((state) => state.decided);
  const shown = useNavSectionStore((state) => state.shown);
  const section = navDecidedByPage(pathname)
    ? (decided ?? shown)
    : customerNavSection(pathname);
  useEffect(() => {
    useNavSectionStore.setState({ shown: section });
  }, [section]);
  return section;
}

/**
 * 이 화면이 떠 있는 동안 헤더 메뉴를 section으로 둔다. null이면 아직 정하지 않았다는 뜻이다.
 * 예: 검토 중 · 반려 · 주문한 견적은 내 주문 · 견적, 그 밖의 견적서는 견적 받기 (quote-sheet.tsx)
 * 화면이 그려지기 전에 바꿔 헤더가 다른 메뉴로 한 번 보였다 바뀌지 않게 한다
 */
export function useHeaderNavSection(section: NavSection | null) {
  useLayoutEffect(() => {
    useNavSectionStore.setState({ decided: section });
    return () => useNavSectionStore.setState({ decided: null });
  }, [section]);
}
