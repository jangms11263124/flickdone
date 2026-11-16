'use client';

import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';

/** 배송지 입력 시안. 입력은 창을 닫으면 사라지며 저장·전송·기부 접수를 하지 않는다. */
export function ExhibitDonationDialog() {
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useState<'museum' | 'museum-contrast'>('museum');
  const trigger = useRef<HTMLButtonElement>(null);

  function changeOpen(nextOpen: boolean) {
    if (nextOpen) {
      // Dialog는 body에 포털로 열리므로 작품 화면의 전용 테마를 함께 넘긴다.
      const currentTheme = trigger.current
        ?.closest('[data-theme]')
        ?.getAttribute('data-theme');
      setTheme(currentTheme === 'museum-contrast' ? currentTheme : 'museum');
    }
    setOpen(nextOpen);
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button ref={trigger} variant="primary" size="sm">
          기부하기
        </Button>
      </DialogTrigger>
      <DialogContent
        data-theme={theme}
        style={{ colorScheme: theme === 'museum-contrast' ? 'dark' : 'light' }}
      >
        <DialogHeader>
          <DialogTitle>기부 배송지 입력</DialogTitle>
          <DialogDescription>
            배송지를 입력해볼 수 있어요. 입력 내용은 저장하거나 전송하지 않아요.
          </DialogDescription>
        </DialogHeader>
        <form
          autoComplete="off"
          noValidate
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            setOpen(false);
          }}
        >
          <DialogBody className="grid gap-4 py-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="받는 분">
                <Input name="recipientName" maxLength={50} />
              </Field>
              <Field label="연락처">
                <Input name="phone" type="tel" inputMode="tel" maxLength={20} />
              </Field>
            </div>
            <Field label="우편번호">
              <Input
                name="postalCode"
                inputMode="numeric"
                maxLength={5}
                placeholder="5자리 숫자"
                className="w-32 tabular-nums"
              />
            </Field>
            <Field label="주소">
              <Textarea
                name="address1"
                rows={2}
                maxLength={200}
                placeholder="도로명 또는 지번 주소"
              />
            </Field>
            <Field label="상세 주소 (선택)">
              <Input name="address2" maxLength={200} />
            </Field>
            <Field label="배송 요청 (선택)">
              <Input name="note" maxLength={200} />
            </Field>
          </DialogBody>
          <DialogFooter divider>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setOpen(false)}
            >
              취소
            </Button>
            <Button type="submit">입력 완료</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
