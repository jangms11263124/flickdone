'use client';

import { useId, useRef, useState, useTransition, type FormEvent } from 'react';
import { Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { isApiError } from '@/lib/api';
import { cn } from '@/lib/utils';
import { renameFile } from '../api/files-api';

/** 이름 줄기 상한 (BE `FILE_NAME_STEM_MAX`, UTF-16 길이) */
const NAME_MAX = 100;
/** 서버가 거절하는 글자: 경로 구분 · Windows 예약 문자 (제어문자도 거절) */
const RESERVED = String.raw`\/:*?"<>|`;

const hasForbidden = (text: string) =>
  [...text].some((c) => {
    const code = c.codePointAt(0) ?? 0;
    return code < 0x20 || code === 0x7f || RESERVED.includes(c);
  });

/** 이름의 모델 확장자. 없으면 .stl (말로 만든 모델은 STL) */
export function modelExtension(name: string) {
  return /\.(stl|obj)$/i.exec(name)?.[0].toLowerCase() ?? '.stl';
}

/**
 * 칩 안 연필 뒤에 ✕가 올 때 둘 사이를 좁힌다 (5차 QA 16번).
 * 두 버튼은 각각 44px 클릭 영역을 차지하고, 그 안에서 연필 원은 오른쪽·✕ 원은 왼쪽에 둔다.
 * 보이는 원은 맞닿지만 이름 선택 영역은 덮지 않는다
 */
export const CHIP_RENAME_BEFORE_REMOVE = 'justify-items-end';
export const CHIP_REMOVE_AFTER_RENAME = 'justify-items-start';

/** 이름 줄기 (끝의 .stl · .obj를 뗀 것) */
export function nameStem(name: string) {
  return name.replace(/\.(stl|obj)$/i, '');
}

/** 저장할 이름 줄기: 앞뒤 공백을 지우고 이어진 띄어쓰기는 한 칸으로 줄인다. 서버와 같은 규칙이다 */
export function cleanStem(stem: string) {
  return stem.trim().replace(/ {2,}/g, ' ');
}

/** 고객이 적은 이름의 문제. 없으면 null. 서버와 같은 규칙이다 (PATCH /files/{fileId}) */
export function renameProblem(stem: string): string | null {
  const trimmed = cleanStem(stem);
  if (!trimmed) return '이름을 적어주세요.';
  if (trimmed.length > NAME_MAX)
    return `이름은 ${NAME_MAX}자까지 쓸 수 있어요.`;
  if (hasForbidden(trimmed))
    return String.raw`\ / : * ? " < > | 는 쓸 수 없어요.`;
  return null;
}

function renameFailure(error: unknown) {
  if (isApiError(error, 'NOT_FOUND')) return '파일을 찾지 못했어요.';
  if (isApiError(error, 'FILE_DELETED'))
    return '지운 파일이라 이름을 바꿀 수 없어요.';
  if (isApiError(error, 'VALIDATION_FAILED')) return '쓸 수 없는 이름이에요.';
  return '이름을 바꾸지 못했어요. 잠시 후 다시 시도해주세요.';
}

type RenameButtonProps = {
  /** 지금 이름 (확장자 포함) */
  name: string;
  /** 새 이름 줄기를 받아 저장한다. 실패하면 던진다(창에 알린다) */
  onRename: (stem: string) => Promise<void>;
  disabled?: boolean;
  /**
   * chip: 모델 준비 칩 안(칩 높이 44px만큼 누르는 자리, ✕와 같은 모양).
   * inline: 파일 탭 · 품목 줄 안 작은 아이콘 버튼(보이는 32px, 누르는 자리 44px)
   */
  look?: 'chip' | 'inline';
  className?: string;
};

/**
 * 파일 이름 옆 연필(4차 QA 8번). 글자 없이 아이콘만 두고 화면 읽기에는 '○○ 이름 바꾸기'로 읽힌다(docs/ui-rules.md 10.4).
 * 누르면 확인 창에서 확장자를 뺀 이름만 고친다. 확장자는 칸 뒤에 흐리게 두어 바꾸지 않는다.
 * 저장하면 창을 닫고 포커스는 연필로 돌아간다
 */
export function RenameButton({
  name,
  onRename,
  disabled = false,
  look = 'inline',
  className,
}: Readonly<RenameButtonProps>) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const label = `${name} 이름 바꾸기`;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        {look === 'chip' ? (
          <button
            type="button"
            aria-label={label}
            disabled={disabled}
            className={cn(
              // 칩 높이만큼 누르는 자리 44 × 44 (docs/ui-rules.md 2.4). 바탕은 가운데 원만
              'group grid h-full w-11 shrink-0 items-center justify-items-center text-muted-foreground hover:text-foreground disabled:opacity-60',
              className,
            )}
          >
            <span className="grid size-8 place-items-center rounded-full group-hover:bg-accent">
              <Pencil className="size-3.5" aria-hidden="true" />
            </span>
          </button>
        ) : (
          <Button
            variant="quiet"
            size="icon-sm"
            aria-label={label}
            disabled={disabled}
            className={cn('text-muted-foreground', className)}
          >
            <Pencil aria-hidden="true" />
          </Button>
        )}
      </DialogTrigger>
      <DialogContent size="confirm">
        {open && (
          <RenameForm
            name={name}
            onPendingChange={setPending}
            onCancel={() => setOpen(false)}
            onRename={async (stem) => {
              await onRename(stem);
              setOpen(false);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

/** 내 모델 파일(fileId) 이름 바꾸기. 바뀐 이름(확장자 포함)을 onRenamed로 넘긴다 */
export function RenameFileButton({
  fileId,
  onRenamed,
  ...props
}: Readonly<
  Omit<RenameButtonProps, 'onRename'> & {
    fileId: string;
    onRenamed: (name: string) => void;
  }
>) {
  return (
    <RenameButton
      {...props}
      onRename={async (stem) => {
        const file = await renameFile(fileId, stem);
        onRenamed(file.fileName ?? `${stem}${modelExtension(props.name)}`);
      }}
    />
  );
}

function RenameForm({
  name,
  onPendingChange,
  onCancel,
  onRename,
}: Readonly<{
  name: string;
  onPendingChange: (pending: boolean) => void;
  onCancel: () => void;
  onRename: (stem: string) => Promise<void>;
}>) {
  const formId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [stem, setStem] = useState(() => nameStem(name));
  const [error, setError] = useState<string | undefined>();
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const extension = modelExtension(name);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const problem = renameProblem(stem);
    setFailure(null);
    if (problem) {
      setError(problem);
      inputRef.current?.focus();
      return;
    }
    const next = cleanStem(stem);
    // 바뀌지 않았으면 보내지 않고 닫는다
    if (next === nameStem(name)) {
      onCancel();
      return;
    }
    onPendingChange(true);
    startTransition(async () => {
      try {
        await onRename(next);
      } catch (error_) {
        setFailure(renameFailure(error_));
      } finally {
        onPendingChange(false);
      }
    });
  };

  return (
    <>
      <DialogHeader showCloseButton={false}>
        <DialogTitle>이름 바꾸기</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <form
          id={formId}
          method="post"
          noValidate
          onSubmit={submit}
          className="grid gap-3 pb-1"
        >
          <Field label="새 이름" error={error}>
            <div className="flex items-center gap-2">
              <Input
                ref={inputRef}
                name="name"
                autoComplete="off"
                value={stem}
                maxLength={NAME_MAX + 20}
                autoFocus
                onChange={(event) => {
                  setStem(event.target.value);
                  setError(undefined);
                  setFailure(null);
                }}
                className="font-filename"
              />
              {/* 확장자는 바꾸지 않는다. 서버가 파일 형식대로 붙인다 */}
              <span
                aria-hidden="true"
                className="shrink-0 font-filename text-body text-muted-foreground"
              >
                {extension}
              </span>
            </div>
          </Field>
          {failure && (
            <p
              role="alert"
              className="rounded-card bg-danger-bg p-3 text-label text-danger"
            >
              {failure}
            </p>
          )}
        </form>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="quiet" disabled={pending}>
            취소
          </Button>
        </DialogClose>
        <Button
          type="submit"
          form={formId}
          variant="quiet-primary"
          loading={pending}
          loadingText="바꾸는 중"
        >
          바꾸기
        </Button>
      </DialogFooter>
    </>
  );
}
