'use client';

import * as React from 'react';
import { flushSync } from 'react-dom';
import { Eye, EyeOff } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Input } from './input';

type PasswordInputProps = Omit<React.ComponentProps<'input'>, 'type'>;

/**
 * 비밀번호 입력과 보기 버튼. 휴대폰에서도 입력한 값을 확인할 수 있게 한다.
 * 버튼 이름은 "비밀번호 보기"로 두고 켜짐 · 꺼짐은 aria-pressed로 알린다. Field 안이면 입력에 연결이 붙는다.
 * 보이는 채로 제출하면 브라우저가 비밀번호 칸으로 알아보지 못해 저장을 제안하지 않으므로, 폼이 제출될 때 다시 숨긴다
 */
function PasswordInput({ className, disabled, ...props }: PasswordInputProps) {
  const [visible, setVisible] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const Icon = visible ? EyeOff : Eye;

  React.useEffect(() => {
    const form = inputRef.current?.form;
    if (!form) return;
    // 캡처 단계라 React의 onSubmit보다 먼저 type을 password로 돌린다
    const hide = () => flushSync(() => setVisible(false));
    form.addEventListener('submit', hide, { capture: true });
    return () => form.removeEventListener('submit', hide, { capture: true });
  }, []);

  return (
    <div data-slot="password-input" className="relative">
      <Input
        {...props}
        ref={inputRef}
        type={visible ? 'text' : 'password'}
        disabled={disabled}
        className={cn('pr-12', className)}
      />
      <button
        type="button"
        aria-label="비밀번호 보기"
        aria-pressed={visible}
        disabled={disabled}
        onClick={() => setVisible((shown) => !shown)}
        className="absolute inset-y-0 right-0 grid w-12 place-items-center rounded-r-field text-muted-foreground transition-colors hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60"
      >
        <Icon className="size-5" aria-hidden="true" />
      </button>
    </div>
  );
}

export { PasswordInput };
