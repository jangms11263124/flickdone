'use client';

import { useId, type ReactNode } from 'react';
import { Sparkles } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { TabList, tabPanelProps } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';

export type AssistantTab = 'chat' | 'conditions';

/**
 * 탭 아래 입력창 문구 (와이어프레임 v1.1 02). 모양 글 · 조건 글을 한 칸에 쓴다.
 * 아래 안내는 키 안내만 둔다. '모양 · 조건 모두 여기에 적어요'는 입력창 안 글과 같은 말이라 뺐고, 터치 화면은 안내 줄이 없다 (docs/screens.md 5장 39번)
 */
export const ASSISTANT_COMPOSER = {
  label: 'AI에게 보낼 글',
  placeholder: '만들고 싶은 모양이나 원하는 조건을 적어주세요',
  keyHint: true,
};

/**
 * 보낸 글을 조건으로만 쓸 때 입력창 안 글. 모양을 만들어 준다고 하지 않는다.
 * 말로 만들기가 닫힌 첫 화면(운영 빌드)과 제작 조건 화면이 쓴다 (docs/screens.md 5장 39 · 46번)
 */
export const CONDITION_PLACEHOLDER = '원하는 조건을 적어주세요';

/** 눌러서 입력창을 채우는 조건 예시 (docs/screens.md 5장 39 · 46번) */
export const CONDITION_EXAMPLES = [
  '흰색으로 5개',
  '다음 주 금요일까지',
  '표면은 매끈하게',
];

type AssistantPanelProps = {
  tab: AssistantTab;
  onTabChange: (tab: AssistantTab) => void;
  /** AI 대화 탭 내용 (대화 목록 · 예시 칩) */
  chat: ReactNode;
  /** 제작 조건 탭 내용 */
  conditions: ReactNode;
  /** 탭 아래 늘 있는 입력창 */
  composer: ReactNode;
  /** 어느 탭을 보든 보여야 하는 오류 (예: 저장 실패). 입력창 바로 위에 둔다 */
  alert?: ReactNode;
  /** 제작 조건 탭 이름 옆 표시 (예: 답할 질문 수) */
  conditionsBadge?: ReactNode;
  /** 탭 위에 둘 것 (휴대폰 시트의 손잡이) */
  top?: ReactNode;
  className?: string;
};

/**
 * 02 오른쪽 칸 (와이어프레임 v1.1): 'AI 대화(베타) / 제작 조건' 탭과 탭 아래 입력창 하나.
 * 첫 화면(QuoteStart)과 제작 조건 화면이 같이 쓰고, 탭마다 내용만 바꿔 끼운다
 */
export function AssistantPanel({
  tab,
  onTabChange,
  chat,
  conditions,
  composer,
  alert,
  conditionsBadge,
  top,
  className,
}: Readonly<AssistantPanelProps>) {
  const id = useId();
  return (
    <section
      aria-label="AI 대화 · 제작 조건"
      className={cn(
        'flex min-h-[30rem] flex-col overflow-hidden rounded-board border border-border bg-card lg:min-h-0',
        className,
      )}
    >
      {top}
      <TabList
        id={id}
        label="AI 대화 · 제작 조건"
        value={tab}
        onValueChange={onTabChange}
        tabs={[
          {
            value: 'chat',
            label: (
              <>
                <Sparkles className="size-4" aria-hidden="true" />
                AI 대화
                <Badge icon={null}>베타</Badge>
              </>
            ),
          },
          {
            value: 'conditions',
            label: (
              <>
                제작 조건
                {conditionsBadge}
              </>
            ),
          },
        ]}
      />
      <div
        {...tabPanelProps(id, 'chat', tab === 'chat')}
        className="flex min-h-0 flex-1 flex-col gap-3 pt-4"
      >
        {chat}
      </div>
      <div
        {...tabPanelProps(id, 'conditions', tab === 'conditions')}
        className="min-h-0 flex-1 overflow-y-auto px-4 pt-4"
      >
        {conditions}
      </div>
      {alert && <div className="px-4 pt-3">{alert}</div>}
      <div className="px-4 pt-3 pb-4">{composer}</div>
    </section>
  );
}
