'use client';

import { useEffect, useEffectEvent, useState } from 'react';

/**
 * 화면 어디에 파일을 떨어뜨려도 받는다 (와이어프레임 02 제작 조건 "다른 파일은 화면 어디에 끌어다 놓아도 올라가요").
 * 끄면(enabled = false) 놓을 수 없다는 커서를 보이고, 브라우저가 파일을 열며 화면을 떠나지 않게만 막는다.
 * dragging: 화면 위에 파일을 끌고 있는 동안 true (안내를 보여 줄 때 쓴다)
 */
export function useWindowFileDrop(
  onFiles: (files: File[]) => void,
  enabled = true,
) {
  const [dragging, setDragging] = useState(false);
  const drop = useEffectEvent((files: File[]) => onFiles(files));

  useEffect(() => {
    let depth = 0; // 자식 요소를 지날 때마다 dragenter · dragleave가 짝으로 온다
    const hasFiles = (event: DragEvent) =>
      event.dataTransfer?.types.includes('Files') ?? false;

    const onEnter = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      depth += 1;
      setDragging(true);
    };
    const onLeave = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const onOver = (event: DragEvent) => {
      if (!hasFiles(event) || !event.dataTransfer) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = enabled ? 'copy' : 'none';
    };
    const onDrop = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth = 0;
      setDragging(false);
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (enabled && files.length > 0) drop(files);
    };

    globalThis.addEventListener('dragenter', onEnter);
    globalThis.addEventListener('dragleave', onLeave);
    globalThis.addEventListener('dragover', onOver);
    globalThis.addEventListener('drop', onDrop);
    return () => {
      globalThis.removeEventListener('dragenter', onEnter);
      globalThis.removeEventListener('dragleave', onLeave);
      globalThis.removeEventListener('dragover', onOver);
      globalThis.removeEventListener('drop', onDrop);
    };
  }, [enabled]);

  return { dragging: enabled && dragging };
}
