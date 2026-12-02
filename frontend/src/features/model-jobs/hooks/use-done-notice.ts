'use client';

import { useState } from 'react';
import type { ModelVersion } from '../utils/model-versions';

type Seen = {
  /** 고객이 본(또는 보는 동안 생긴) 모양 수 */
  count: number;
  /** 다 만들었는데 아직 안 본 모양의 순서 */
  unseen: number | null;
  /** 알림 카드를 닫았는지. 닫아도 모델 칩 점은 볼 때까지 남는다 */
  dismissed: boolean;
};

/**
 * "다 만들었는데 아직 안 본 결과" (와이어프레임 02 제작 조건 "다 만들면 알림"). 고객이 다른 모델 · 제작 조건 탭을
 * 보는 동안 모양이 다 만들어지면 unseen이 생긴다. 02 화면은 unseen이면 모델 칩에 점을 찍고, notice면 알림 카드를
 * 띄운다(S15P31D110-236, -230 모델 칩 머지 뒤). 그 모델 · AI 대화를 보면(viewing) 저절로 지운다.
 * - viewing: 이 말로 만들기 모델을 골랐고 그 결과가 보이는 동안 true (02 화면이 정한다)
 * - dismiss: 알림 카드만 닫는다. 칩 점은 볼 때까지 둔다
 */
export function useDoneNotice({
  versions,
  viewing,
}: {
  versions: readonly ModelVersion[];
  viewing: boolean;
}) {
  const [seen, setSeen] = useState<Seen>({
    count: versions.length,
    unseen: null,
    dismissed: false,
  });
  // 새 모양이 생기거나 고객이 보면 맞춘다 (렌더 중 상태 맞추기)
  if (viewing && (seen.unseen !== null || seen.count !== versions.length)) {
    setSeen({ count: versions.length, unseen: null, dismissed: false });
  } else if (!viewing && versions.length > seen.count) {
    setSeen({
      count: versions.length,
      unseen: versions.length - 1,
      dismissed: false,
    });
  } else if (versions.length < seen.count) {
    // 목록이 줄면(다른 모델로 새로 시작) 처음부터
    setSeen({ count: versions.length, unseen: null, dismissed: false });
  }

  const unseen =
    seen.unseen !== null && seen.unseen < versions.length ? seen.unseen : null;
  return {
    /** 아직 안 본 모양의 순서. 모델 칩 점 */
    unseen,
    /** 알림 카드에 보일 모양의 순서 */
    notice: unseen !== null && !seen.dismissed ? unseen : null,
    /** 알림 카드의 닫기 */
    dismiss() {
      setSeen((prev) => ({ ...prev, dismissed: true }));
    },
  };
}
