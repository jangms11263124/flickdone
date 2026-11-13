'use client';

import {
  useEffect,
  useId,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { ChevronDown, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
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
  // 키 안내('Enter 보내기 · Shift+Enter 줄바꿈')는 두지 않는다. 채팅 서비스처럼 Enter로 보낸다 (S15P31D110-344, -370)
  keyHint: false,
};

/**
 * 보낸 글을 조건으로만 쓸 때 입력창 안 글. 모양을 만들어 준다고 하지 않는다.
 * 말로 만들기가 닫힌 첫 화면(운영 빌드)과 제작 조건 화면이 쓴다 (docs/screens.md 5장 39 · 46번)
 */
export const CONDITION_PLACEHOLDER = '원하는 조건을 적어주세요';

/** 눌러서 입력창을 채우는 조건 예시 (docs/screens.md 5장 39 · 46번). 두 개만 둔다 (S15P31D110-370) */
export const CONDITION_EXAMPLES = ['흰색으로 5개', '다음 주 금요일까지'];

type AssistantPanelProps = {
  singleTab?: AssistantTab;
  tab: AssistantTab;
  onTabChange: (tab: AssistantTab) => void;
  /** AI 대화 탭 내용 (대화 목록 · 예시 칩) */
  chat: ReactNode;
  /** 제작 조건 탭 내용 */
  conditions: ReactNode;
  /** 탭 아래 입력창 */
  composer: ReactNode;
  /**
   * 제작 조건 탭에서도 입력창을 둔다(기본). 제작 조건 화면은 끈다: 조건을 고르는 탭에 입력창(약 90px)이 붙어
   * 고정 높이 칸에서 수량 · 희망 수령일이 밀렸다. 글은 AI 대화 탭에서 쓴다 (S15P31D110-345)
   */
  composerOnConditions?: boolean;
  /** 입력창 칸. 데스크톱에서 'AI 대화' 탭을 누르면 여기로 포커스를 옮긴다 */
  composerRef?: RefObject<HTMLTextAreaElement | null>;
  /** 어느 탭을 보든 보여야 하는 오류 (예: 저장 실패). 입력창 바로 위에 둔다 */
  alert?: ReactNode;
  /** 제작 조건 탭 이름 옆 표시 (예: 답할 질문 수) */
  conditionsBadge?: ReactNode;
  /** 탭 위에 둘 것 (휴대폰 시트의 손잡이) */
  top?: ReactNode;
  /**
   * 칸 전체를 어둡게 덮고 가운데에 둘 것 (비회원 로그인 안내, S15P31D110-370).
   * 있으면 아래 탭 · 대화 · 입력창은 누르거나 키보드로 갈 수 없다(inert)
   */
  overlay?: ReactNode;
  className?: string;
};

/**
 * 02 오른쪽 칸 (와이어프레임 v1.1): 'AI 대화(베타) / 제작 조건' 탭과 탭 아래 입력창 하나.
 * 첫 화면(QuoteStart)과 제작 조건 화면이 같이 쓰고, 탭마다 내용만 바꿔 끼운다.
 * 입력창은 받침 상자 없이 대화 칸 안 아래에 둔다(칠한 칸 자체가 대화와 다른 층으로 보인다, 파랑은 쓰지 않는다, docs/ui-rules.md 2.16)
 */
export function AssistantPanel({
  singleTab,
  tab,
  onTabChange,
  chat,
  conditions,
  composer,
  composerOnConditions = true,
  composerRef,
  alert,
  conditionsBadge,
  top,
  overlay,
  className,
}: Readonly<AssistantPanelProps>) {
  const id = useId();
  // 'AI 대화'를 마우스로 누르면 바로 쓸 수 있게 입력창으로. 키보드로 탭을 고르는 중이면(detail 0) 탭에 두고,
  // 터치 화면은 화면 키보드가 올라와 대화를 가리므로 옮기지 않는다 (docs/screens.md 5장 107번)
  const focusComposer = (value: AssistantTab, event: MouseEvent) => {
    if (value !== 'chat' || event.detail === 0 || !isFinePointer()) return;
    const composer = composerRef?.current;
    // 제작 조건 탭에 입력창이 없으면 탭이 바뀐 뒤에 생기므로 다음 그리기에서 옮긴다
    if (composer) composer.focus();
    else requestAnimationFrame(() => composerRef?.current?.focus());
  };
  return (
    <section
      aria-label={
        singleTab === 'chat'
          ? 'AI 대화'
          : singleTab === 'conditions'
            ? '제작 조건'
            : 'AI 대화 · 제작 조건'
      }
      className={cn(
        'relative flex min-h-[30rem] flex-col overflow-clip rounded-board border border-border bg-card lg:min-h-0',
        className,
      )}
    >
      {/* 덮개가 있으면 아래 내용은 흐리게 두고 누를 수 없게 한다. display: contents라 칸 배치는 그대로다 */}
      <div inert={Boolean(overlay)} className="contents">
        {top}
        {singleTab ? (
          <h2 className="shrink-0 border-b border-border px-4 py-3 text-label font-semibold">
            {singleTab === 'chat' ? 'AI 대화' : '제작 조건'}
            {singleTab === 'conditions' && conditionsBadge}
          </h2>
        ) : (
          <TabList
            id={id}
            label="AI 대화 · 제작 조건"
            value={tab}
            onValueChange={onTabChange}
            onTabClick={focusComposer}
            // 데스크톱은 탭 줄이 조건보다 먼저 눈에 들지 않게 44px(탭 36px)로 낮춘다.
            // 누르는 영역은 ::after로 탭 줄 안쪽 여백(위아래 4px)까지 넓혀 44px를 지킨다(docs/ui-rules.md 2.4)
            className="lg:[&_[role=tab]]:relative lg:[&_[role=tab]]:min-h-9 lg:[&_[role=tab]]:after:absolute lg:[&_[role=tab]]:after:inset-x-0 lg:[&_[role=tab]]:after:-inset-y-1"
            tabs={[
              {
                value: 'chat',
                label: (
                  <>
                    <Sparkles className="size-4" aria-hidden="true" />
                    AI 대화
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
        )}
        {singleTab !== 'conditions' && (
          <div
            {...(singleTab
              ? { role: 'region', 'aria-label': 'AI 대화 내용' }
              : tabPanelProps(id, 'chat', tab === 'chat'))}
            className="flex min-h-0 flex-1 flex-col gap-3 pt-4"
          >
            {chat}
          </div>
        )}
        {singleTab !== 'chat' && (
          <ConditionsPanel
            id={id}
            active={singleTab === 'conditions' || tab === 'conditions'}
            conditions={
              singleTab === 'conditions' ? (
                <>
                  {conditions}
                  {chat}
                </>
              ) : (
                conditions
              )
            }
            standalone={singleTab === 'conditions'}
          />
        )}
        {alert && <div className="px-4 pt-3">{alert}</div>}
        {/* 입력창은 받침 상자 없이 대화 칸 안 아래에 둔다. 칸 위 선이 왼쪽 미리보기 아래 줄(56px)의 위 선과 맞게
            아래 여백을 18px로 둔다(입력창 38px + 18px) */}
        {(singleTab || composerOnConditions || tab === 'chat') && (
          <div className="px-4 pt-3 pb-4.5">{composer}</div>
        )}
      </div>
      {overlay && (
        <div className="absolute inset-0 z-10 grid place-content-center justify-items-center gap-4 bg-background/75 px-6 text-center backdrop-blur-[2px]">
          {overlay}
        </div>
      )}
    </section>
  );
}

/** 아래 끝까지 남은 거리가 이보다 작으면 다 내려 본 것으로 친다 (소수점 스크롤 값 오차) */
const END_SLACK_PX = 8;

/**
 * 제작 조건 탭 칸. 데스크톱은 칸 높이가 화면에 맞춰 고정되고 안에서 스크롤되므로, 아래에 더 있을 때만
 * 아래 끝을 흐리게 하고 '아래 조건 더 보기'를 띄운다. 누르면 끝까지 내리고, 끝에 닿으면 사라진다 (docs/ui-rules.md 3.12).
 * 휴대폰은 칸이 내용 높이대로라 넘치지 않아 버튼이 나오지 않는다
 */
function ConditionsPanel({
  standalone,
  id,
  active,
  conditions,
}: Readonly<{
  id: string;
  active: boolean;
  conditions: ReactNode;
  standalone?: boolean;
}>) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || !active) {
      setMore(false);
      return;
    }
    const measure = () =>
      setMore(
        scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight >
          END_SLACK_PX,
      );
    measure();
    scroller.addEventListener('scroll', measure, { passive: true });
    // 칸 높이(창 크기)나 내용(재질 목록 · 추천 표시)이 바뀌어도 다시 잰다
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(measure);
    observer?.observe(scroller);
    if (contentRef.current) observer?.observe(contentRef.current);
    return () => {
      scroller.removeEventListener('scroll', measure);
      observer?.disconnect();
    };
  }, [active]);

  const scrollToEnd = () => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const reduce =
      globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ??
      false;
    scroller.scrollTo({
      top: scroller.scrollHeight,
      behavior: reduce ? 'auto' : 'smooth',
    });
  };

  return (
    <div
      {...(standalone
        ? { role: 'region', 'aria-label': '제작 조건 내용' }
        : tabPanelProps(id, 'conditions', active))}
      className="relative flex min-h-0 flex-1 flex-col"
    >
      {/* 아래 흐림(높이 3rem)에 키보드로 옮겨 간 칸이 가리지 않게 그만큼 스크롤 여백을 둔다 */}
      <div
        ref={scrollRef}
        className="min-h-0 flex-1 scroll-pb-12 overflow-y-auto px-4 pt-4"
      >
        <div ref={contentRef}>{conditions}</div>
      </div>
      {/* 버튼은 조건 위에 띄우지 않고 칸 아래 자기 줄에 둔다. 띄우면 수량 · 희망 수령일 이름을 가린다.
          스크롤 칸 끝은 흐려 아래에 더 있음을 보인다 */}
      {more && (
        <div className="relative flex shrink-0 justify-center pt-1">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-full h-12 bg-linear-to-t from-card to-transparent"
          />
          <Button size="sm" onClick={scrollToEnd}>
            아래 조건 더 보기
            <ChevronDown aria-hidden="true" />
          </Button>
        </div>
      )}
    </div>
  );
}

/** 마우스처럼 정밀한 포인터가 주 입력인 화면(데스크톱). matchMedia가 없으면(테스트) 아니라고 본다 */
function isFinePointer() {
  return globalThis.matchMedia?.('(pointer: fine)').matches ?? false;
}
