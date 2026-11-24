// @vitest-environment jsdom
import * as React from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import type { Dialog as DialogPrimitive } from 'radix-ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Button } from './button';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from './dialog';
import { Field } from './field';
import { Textarea } from './textarea';

afterEach(cleanup);

/** 확인용: 연 버튼은 DialogTrigger, 취소는 DialogClose */
function ConfirmExample({
  onConfirm,
}: Readonly<{ onConfirm: () => void }>) {
  return (
    <>
      <Button>뒤 화면 버튼</Button>
      <Dialog>
        <DialogTrigger asChild>
          <Button variant="danger">주문 취소</Button>
        </DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>주문을 취소할까요?</DialogTitle>
            <DialogDescription>취소하면 되돌릴 수 없어요.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button>돌아가기</Button>
            </DialogClose>
            <Button variant="danger" onClick={onConfirm}>
              주문 취소하기
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** 입력용: 상태(open)로 열고, 제출 버튼은 form 속성으로 본문의 폼에 잇는다 */
function FormExample({
  onSubmit,
}: Readonly<{
  onSubmit: (reason: string) => Promise<void>;
}>) {
  const [open, setOpen] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string>();
  const formId = React.useId();

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const entry = new FormData(event.currentTarget).get('reason');
    const reason = typeof entry === 'string' ? entry : '';
    if (!reason.trim()) {
      setError('반려 사유를 입력해주세요');
      return;
    }
    setPending(true);
    try {
      await onSubmit(reason);
      setOpen(false);
    } catch {
      setError('반려하지 못했어요. 다시 시도해주세요');
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <Button variant="danger" onClick={() => setOpen(true)}>
        반려
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!pending) setOpen(next);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>반려 사유를 적어주세요</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <form id={formId} onSubmit={handleSubmit}>
              <Field label="반려 사유" error={error}>
                <Textarea name="reason" />
              </Field>
            </form>
          </DialogBody>
          <DialogFooter>
            <DialogClose asChild>
              <Button disabled={pending}>취소</Button>
            </DialogClose>
            <Button
              type="submit"
              form={formId}
              variant="danger"
              loading={pending}
              loadingText="반려하는 중"
            >
              반려하기
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function openConfirm() {
  const opener = screen.getByRole('button', { name: '주문 취소' });
  opener.focus();
  fireEvent.click(opener);
  return { opener, dialog: screen.getByRole('dialog') };
}

function openForm() {
  const opener = screen.getByRole('button', { name: '반려' });
  opener.focus();
  fireEvent.click(opener);
  return { opener, dialog: screen.getByRole('dialog') };
}

/** 어두운 바깥 영역(Overlay) */
function overlay() {
  const element = document.querySelector('[data-slot="dialog-overlay"]');
  if (!element) throw new Error('대화상자 바깥 영역이 없어요');
  return element;
}

/**
 * 마우스로 누르고 뗀다. Radix는 연 뒤 한 틱이 지나야 바깥 누름을 듣고,
 * 왼쪽 버튼은 pointerdown이 아니라 뒤따르는 click에서 닫는다
 */
async function press(target: Element) {
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  fireEvent.pointerDown(target);
  fireEvent.click(target);
}

describe('Dialog', () => {
  it('제목과 설명이 대화상자 이름 · 설명으로 읽힌다', () => {
    render(<ConfirmExample onConfirm={vi.fn()} />);
    const { dialog } = openConfirm();

    expect(dialog.getAttribute('aria-labelledby')).toBe(
      screen.getByText('주문을 취소할까요?').id,
    );
    expect(dialog.getAttribute('aria-describedby')).toBe(
      screen.getByText('취소하면 되돌릴 수 없어요.').id,
    );
    expect(
      screen.getByRole('button', { name: '닫기' }).dataset.slot,
    ).toBe('dialog-close-button');
  });

  it('입력이 없으면 닫기(X)를 건너뛰고 첫 버튼으로 포커스가 간다', async () => {
    render(<ConfirmExample onConfirm={vi.fn()} />);
    openConfirm();

    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe('돌아가기'),
    );
    expect(
      (document.activeElement as HTMLElement | null)?.dataset.slot,
    ).not.toBe('dialog-close-button');
  });

  it('Esc로 닫히고 연 버튼(DialogTrigger)으로 포커스가 돌아온다', async () => {
    render(<ConfirmExample onConfirm={vi.fn()} />);
    const { opener } = openConfirm();

    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: 'Escape',
    });

    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it('안을 누르면 그대로 있고, 바깥을 누르면 닫혀 연 버튼으로 포커스가 돌아온다', async () => {
    render(<ConfirmExample onConfirm={vi.fn()} />);
    const { opener } = openConfirm();

    await press(screen.getByText('주문을 취소할까요?'));
    expect(screen.getByRole('dialog')).toBeTruthy();

    await press(overlay());

    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it('하단 DialogClose 버튼으로 닫힌다', async () => {
    const onConfirm = vi.fn();
    render(<ConfirmExample onConfirm={onConfirm} />);
    const { opener } = openConfirm();

    fireEvent.click(screen.getByRole('button', { name: '돌아가기' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onConfirm).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it('열려 있는 동안 뒤 화면은 스크롤 · 포커스 · 읽기에서 빠진다', async () => {
    const { container } = render(<ConfirmExample onConfirm={vi.fn()} />);
    const { dialog } = openConfirm();
    await waitFor(() =>
      expect(dialog.contains(document.activeElement)).toBe(true),
    );

    expect(document.body.dataset.scrollLocked).toBeDefined();
    expect(container.getAttribute('aria-hidden')).toBe('true');

    screen.getByRole('button', { name: '뒤 화면 버튼', hidden: true }).focus();
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it('입력이 있으면 첫 입력으로 포커스가 가고, 상태로 연 대화상자도 닫기(X)로 닫으면 연 버튼으로 돌아온다', async () => {
    render(<FormExample onSubmit={vi.fn()} />);
    const { opener } = openForm();

    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByLabelText('반려 사유')),
    );

    fireEvent.click(screen.getByRole('button', { name: '닫기' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it('입력용: 하단 제출 버튼이 본문의 폼을 제출하고, 실패하면 입력을 지키며 열린 채로 둔다', async () => {
    const onSubmit = vi
      .fn<(reason: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(undefined);
    render(<FormExample onSubmit={onSubmit} />);
    const { opener } = openForm();
    const reason = screen.getByLabelText<HTMLTextAreaElement>('반려 사유');

    fireEvent.click(screen.getByRole('button', { name: '반려하기' }));
    expect(await screen.findByText('반려 사유를 입력해주세요')).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(reason, { target: { value: '벽 두께가 너무 얇아요' } });
    fireEvent.click(screen.getByRole('button', { name: '반려하기' }));
    expect(
      await screen.findByText('반려하지 못했어요. 다시 시도해주세요'),
    ).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(reason.value).toBe('벽 두께가 너무 얇아요');

    fireEvent.click(screen.getByRole('button', { name: '반려하기' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onSubmit).toHaveBeenLastCalledWith('벽 두께가 너무 얇아요');
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it('라디오 묶음은 선택된 항목으로, 입력란은 값을 전체 선택해 포커스한다', async () => {
    function Choices({ withAmount }: Readonly<{ withAmount: boolean }>) {
      return (
        <Dialog open>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>재질 바꾸기</DialogTitle>
            </DialogHeader>
            <DialogBody>
              {withAmount && (
                <input aria-label="조정 금액" defaultValue="84000" />
              )}
              <input type="radio" name="material" aria-label="화이트" />
              <input
                type="radio"
                name="material"
                aria-label="고강도"
                defaultChecked
              />
            </DialogBody>
          </DialogContent>
        </Dialog>
      );
    }

    render(<Choices withAmount={false} />);
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByLabelText('고강도')),
    );

    cleanup();
    render(<Choices withAmount />);
    const amount = await screen.findByLabelText<HTMLInputElement>('조정 금액');
    await waitFor(() => expect(document.activeElement).toBe(amount));
    expect([amount.selectionStart, amount.selectionEnd]).toEqual([0, 5]);
  });

  it('divider를 주면 하단 위에 구분선을 긋는다', () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>재질 · 후공정 바꾸기</DialogTitle>
          </DialogHeader>
          <DialogFooter divider>
            <Button>취소</Button>
          </DialogFooter>
          <DialogFooter>
            <Button>다음</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>,
    );

    const [withDivider, withoutDivider] = Array.from(
      document.querySelectorAll('[data-slot="dialog-footer"]'),
    );
    expect(withDivider.className).toContain('border-t');
    expect(withoutDivider.className).not.toContain('border-t');
  });

  it('휴대폰에서는 바로 놓인 버튼 · 링크가 하단 줄을 같은 폭으로 나눈다', () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>탈퇴할까요?</DialogTitle>
          </DialogHeader>
          <DialogFooter>
            <Button>돌아가기</Button>
            <Button variant="danger">탈퇴하기</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>,
    );

    const footer = document.querySelector('[data-slot="dialog-footer"]');
    expect(footer?.className).toContain('max-md:[&>:is(a,button)]:flex-1');
    expect(footer?.className).toContain('justify-end');
  });

  it('펼친 props에 modal: false가 섞여 와도 모달로 뜬다', () => {
    const rootProps: DialogPrimitive.DialogProps = { open: true, modal: false };
    render(
      <Dialog {...rootProps}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>재질 바꾸기</DialogTitle>
          </DialogHeader>
        </DialogContent>
      </Dialog>,
    );

    expect(screen.getByRole('dialog', { name: '재질 바꾸기' })).toBeTruthy();
    expect(document.body.dataset.scrollLocked).toBeDefined();
  });

  it('처리 중에는 Esc · 바깥 누름으로 닫히지 않는다', async () => {
    let finish = () => {};
    const onSubmit = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    render(<FormExample onSubmit={onSubmit} />);
    openForm();
    fireEvent.change(screen.getByLabelText('반려 사유'), {
      target: { value: '파일이 깨졌어요' },
    });

    fireEvent.click(screen.getByRole('button', { name: '반려하기' }));
    await screen.findByText('반려하는 중');
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: 'Escape',
    });
    await press(overlay());

    expect(screen.getByRole('dialog')).toBeTruthy();
    finish();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('확인 창(size confirm)은 좁고 안쪽 여백이 작으며, 글자 버튼의 글자 끝이 본문 끝에 맞게 아래 줄을 넓힌다 (S15P31D110-380)', () => {
    render(
      <Dialog open>
        <DialogContent size="confirm">
          <DialogHeader showCloseButton={false}>
            <DialogTitle>삭제할까요?</DialogTitle>
          </DialogHeader>
          <DialogBody>본문</DialogBody>
          <DialogFooter>
            <Button variant="quiet">취소</Button>
            <Button variant="quiet-danger">삭제하기</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>,
    );
    const dialog = screen.getByRole('dialog');
    const slot = (name: string) =>
      dialog.querySelector(`[data-slot="${name}"]`)?.className ?? '';
    expect(dialog.className).toContain('max-w-100');
    expect(slot('dialog-header')).toContain('px-6');
    expect(slot('dialog-header')).not.toContain('px-8');
    expect(slot('dialog-body')).toContain('px-6');
    // 본문 여백 24px - 버튼 여백 18px
    expect(slot('dialog-footer')).toContain('mx-1.5');
    expect(slot('dialog-footer')).not.toContain('mb-8');
    // 마우스를 올려도 바탕 없이 밑줄만 (S15P31D110-380)
    expect(slot('dialog-footer')).toContain(
      '[&>:is(a,button)]:hover:bg-transparent',
    );
    expect(
      screen.getByRole('button', { name: '삭제하기' }).className,
    ).toContain('text-danger');
    expect(
      screen.getByRole('button', { name: '삭제하기' }).className,
    ).not.toContain('border-danger');
  });

  it('기본 크기는 그대로 넓은 여백을 쓴다', () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>제목</DialogTitle>
          </DialogHeader>
          <DialogFooter>
            <Button>닫기</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>,
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toContain('max-w-125');
    expect(
      dialog.querySelector('[data-slot="dialog-footer"]')?.className,
    ).toContain('mx-8');
  });
});
