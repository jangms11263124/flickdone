'use client';

import { useEffect, useState, type RefObject } from 'react';

/** 칩 줄 앞뒤 흐림 폭 (2.5rem) */
export const CHIP_STRIP_FADE_PX = 40;
/** 끝까지 남은 거리가 이보다 작으면 다 민 것으로 친다 (소수점 스크롤 값 오차) */
const END_SLACK_PX = 1;

/**
 * 한 줄로 옆으로 미는 칩 줄 (견적 시작 화면 올린 파일 칩 · 제작 조건 화면 파일 칩, docs/ui-rules.md 7.5).
 * 앞뒤로 더 있는 쪽 끝만 흐리는 mask를 돌려주고, 세로 휠을 가로 밀기로 바꾼다.
 * 넘치지 않거나 그쪽 끝에 닿았으면 휠은 페이지 스크롤에 맡긴다.
 * count(칩 수)가 바뀌면 다시 잰다. 칩 폭이 바뀌어도(배지가 빠짐 등) 다시 잰다
 */
export function useChipStrip(
  listRef: RefObject<HTMLElement | null>,
  count: number,
): string | undefined {
  const edges = useStripEdges(listRef, count);
  return chipStripMask(edges.before, edges.after);
}

/** 옆으로 미는 줄의 앞뒤에 더 있는지 */
export type StripEdges = { before: boolean; after: boolean };

/**
 * 옆으로 미는 줄의 앞뒤에 더 있는지 잰다. wheel이 true면(칩 줄) 세로 휠을 가로 밀기로 바꾼다.
 * 화면 폭을 다 쓰는 카드 줄(02 이어 할 견적)은 휠을 페이지에 두고 화살표 버튼으로 민다 (S15P31D110-380)
 */
export function useStripEdges(
  listRef: RefObject<HTMLElement | null>,
  count: number,
  { wheel = true }: { wheel?: boolean } = {},
): StripEdges {
  const [edges, setEdges] = useState<StripEdges>({
    before: false,
    after: false,
  });
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const measure = () => {
      const before = list.scrollLeft > END_SLACK_PX;
      const after =
        list.scrollWidth - list.scrollLeft - list.clientWidth > END_SLACK_PX;
      setEdges((prev) =>
        prev.before === before && prev.after === after
          ? prev
          : { before, after },
      );
    };
    const onWheel = (event: WheelEvent) => {
      if (list.scrollWidth <= list.clientWidth) return;
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      const atStart = list.scrollLeft <= 0;
      const atEnd =
        list.scrollLeft + list.clientWidth >= list.scrollWidth - END_SLACK_PX;
      if ((event.deltaY < 0 && atStart) || (event.deltaY > 0 && atEnd)) return;
      event.preventDefault();
      list.scrollLeft += event.deltaY;
    };
    measure();
    list.addEventListener('scroll', measure, { passive: true });
    if (wheel) list.addEventListener('wheel', onWheel, { passive: false });
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(measure);
    observer?.observe(list);
    for (const chip of list.children) observer?.observe(chip);
    return () => {
      list.removeEventListener('scroll', measure);
      list.removeEventListener('wheel', onWheel);
      observer?.disconnect();
    };
  }, [listRef, count, wheel]);
  return edges;
}

/** 칩 줄 앞뒤 흐림. 더 있는 쪽만 흐린다 */
export function chipStripMask(before: boolean, after: boolean) {
  if (!before && !after) return undefined;
  const start = before ? `transparent, black ${CHIP_STRIP_FADE_PX}px` : 'black';
  const end = after
    ? `black calc(100% - ${CHIP_STRIP_FADE_PX}px), transparent`
    : 'black';
  return `linear-gradient(to right, ${start}, ${end})`;
}

/**
 * 칩이 줄 밖이나 흐린 끝에 걸려 있으면 줄 안에서만 밀어 보이게 한다(scrollIntoView는 페이지까지 움직여 쓰지 않는다).
 * 앞 끝이 흐리지 않았으면(맨 앞) 왼쪽은 gutter만 남긴다. 이미 다 보이면 그대로 둔다
 */
export function revealChip(
  list: HTMLElement,
  chip: Element,
  { gutter = 0, smooth = false }: { gutter?: number; smooth?: boolean } = {},
) {
  if (list.scrollWidth <= list.clientWidth) return;
  const box = list.getBoundingClientRect();
  const rect = chip.getBoundingClientRect();
  const leftLimit =
    box.left + (list.scrollLeft > END_SLACK_PX ? CHIP_STRIP_FADE_PX : gutter);
  const rightLimit = box.right - CHIP_STRIP_FADE_PX;
  let left: number;
  if (rect.left < leftLimit) left = list.scrollLeft - (leftLimit - rect.left);
  else if (rect.right > rightLimit)
    left = list.scrollLeft + (rect.right - rightLimit);
  else return;
  if (typeof list.scrollTo === 'function') {
    list.scrollTo({ left, behavior: smooth ? 'smooth' : 'auto' });
  } else {
    list.scrollLeft = left;
  }
}
