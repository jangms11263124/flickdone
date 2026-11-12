import * as React from 'react';
import { Check } from 'lucide-react';
import { cn } from '@/lib/utils';

type CheckboxProps = Omit<React.ComponentProps<'input'>, 'type'> & {
  /** 상자를 감싼 틀의 className (줄 맞춤 여백 등). 입력에는 className을 주지 않는다 */
  className?: string;
  /**
   * 상자에 포커스 선을 긋는다(기본). 감싼 칩이 고른 표시 · 포커스 선을 그리는 곳(02 · 05-2 후처리 · 고정밀 칩)은
   * false로 두어 선이 두 겹이 되지 않게 한다
   */
  focusRing?: boolean;
};

/**
 * 고객 화면 체크박스 (S15P31D110-327). 브라우저 기본 상자는 다크 화면에서 회색으로 채워져 꺼진 것처럼 보여 직접 그린다.
 * 보이는 상자는 20px 네모(입력 칸과 같은 테두리색), 체크하면 파란 채움에 체크 표시.
 * 실제 입력은 상자 위에 투명하게 겹쳐 44px로 넓혀 누르는 영역을 지킨다(라벨 줄 밖에서 써도 44px).
 * 포커스 선은 상자에, 오류(aria-invalid)는 2px 빨간 테두리(입력 칸 오류 두 겹과 같은 굵기), 꺼짐(disabled · 꺼진 fieldset 안)은 꺼진 바탕으로 보인다.
 * 이름은 감싼 <label>의 글자로 붙인다
 */
function Checkbox({ className, focusRing = true, ...props }: CheckboxProps) {
  return (
    <span
      data-slot="checkbox"
      className={cn(
        'relative inline-grid size-5 shrink-0 place-items-center',
        className,
      )}
    >
      <input
        type="checkbox"
        // 상자(20px)보다 사방 12px 넓은 44px. 투명이라 포커스 선은 뒤에 그린 상자가 대신 긋고, 상자 · 체크는 누르기를 입력으로 흘려보낸다
        className="peer absolute -inset-3 m-0 cursor-pointer appearance-none opacity-0 disabled:cursor-not-allowed"
        {...props}
      />
      <span
        aria-hidden="true"
        className={cn(
          'pointer-events-none size-5 rounded-badge border-[1.5px] border-input bg-background transition-colors peer-checked:border-primary peer-checked:bg-primary peer-aria-invalid:border-2 peer-aria-invalid:border-danger peer-disabled:border-border peer-disabled:bg-disabled peer-disabled:peer-checked:border-disabled-text peer-disabled:peer-checked:bg-disabled-text',
          focusRing &&
            'peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring peer-aria-invalid:peer-focus-visible:outline-danger',
        )}
      />
      <Check
        aria-hidden="true"
        strokeWidth={3.2}
        className="pointer-events-none absolute size-3.5 text-primary-foreground opacity-0 peer-checked:opacity-100 peer-disabled:text-disabled"
      />
    </span>
  );
}

export { Checkbox };
