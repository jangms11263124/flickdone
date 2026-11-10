'use client';

import { useRef, useState, type SubmitEvent } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  createExhibit,
  updateExhibit,
  type AdminExhibit,
} from '../api/exhibits-api';
import {
  changedFields,
  DESCRIPTION_MAX,
  EMPTY_FORM,
  formOf,
  saveFailure,
  TITLE_MAX,
  validateExhibit,
  type ExhibitForm,
  type ExhibitFormErrors,
} from '../utils/exhibit-form';

type Props = {
  /** 없으면 새로 등록 */
  exhibit: AdminExhibit | null;
  onClose: () => void;
  onSaved: (saved: AdminExhibit) => void;
};

/** 작품 등록·고치기 (POST /admin/exhibits, PATCH /admin/exhibits/{exhibitId}). 요청 중에는 닫히지 않는다 */
export function ExhibitDialog({ exhibit, onClose, onSaved }: Readonly<Props>) {
  const [form, setForm] = useState<ExhibitForm>(
    exhibit ? formOf(exhibit) : EMPTY_FORM,
  );
  const [errors, setErrors] = useState<ExhibitFormErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const sending = useRef(false);
  const numberInput = useRef<HTMLInputElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const descriptionInput = useRef<HTMLTextAreaElement>(null);

  const edit = (values: Partial<ExhibitForm>) => {
    setForm((current) => ({ ...current, ...values }));
    setErrors({});
    setFailure(null);
  };

  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (sending.current) return;
    const checked = validateExhibit(form);
    if ('errors' in checked) {
      setErrors(checked.errors);
      const { errors: problems } = checked;
      if (problems.number) numberInput.current?.focus();
      else if (problems.title) titleInput.current?.focus();
      else descriptionInput.current?.focus();
      return;
    }
    const changes = exhibit ? changedFields(exhibit, checked.body) : null;
    if (exhibit && !changes) {
      onClose();
      return;
    }
    sending.current = true;
    setPending(true);
    try {
      onSaved(
        exhibit
          ? await updateExhibit(exhibit.exhibitId, changes!)
          : await createExhibit(checked.body),
      );
    } catch (error) {
      const result = saveFailure(error);
      if (result.field) setErrors({ [result.field]: result.message });
      else setFailure(result.message);
    } finally {
      sending.current = false;
      setPending(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent aria-busy={pending || undefined}>
        <DialogHeader>
          <DialogTitle>{exhibit ? '작품 고치기' : '작품 등록'}</DialogTitle>
          <DialogDescription>
            방문자는 번호를 입력하거나 말해서 이 설명을 들어요.
          </DialogDescription>
        </DialogHeader>
        <form
          noValidate
          onSubmit={submit}
          className="flex min-h-0 flex-1 flex-col"
        >
          <DialogBody className="grid gap-4 py-4">
            <Field
              label="작품 번호"
              description="1부터 9999까지. 숨긴 작품의 번호는 다시 쓸 수 없어요."
              error={errors.number}
            >
              <Input
                ref={numberInput}
                inputMode="numeric"
                autoComplete="off"
                maxLength={4}
                value={form.number}
                disabled={pending}
                onChange={(event) => edit({ number: event.target.value })}
              />
            </Field>
            <Field label="제목" error={errors.title}>
              <Input
                ref={titleInput}
                autoComplete="off"
                maxLength={TITLE_MAX}
                value={form.title}
                disabled={pending}
                onChange={(event) => edit({ title: event.target.value })}
              />
            </Field>
            <Field
              label="설명"
              description="음성이 없을 때 화면에 보이고, 화면 읽기 프로그램이 읽어요."
              error={errors.description}
            >
              <Textarea
                ref={descriptionInput}
                rows={6}
                maxLength={DESCRIPTION_MAX}
                value={form.description}
                disabled={pending}
                onChange={(event) => edit({ description: event.target.value })}
              />
            </Field>
            {failure && (
              <p
                role="alert"
                className="rounded-field bg-danger-bg px-4 py-3 text-label text-danger"
              >
                {failure}
              </p>
            )}
          </DialogBody>
          <DialogFooter divider>
            <Button disabled={pending} onClick={onClose}>
              취소
            </Button>
            <Button
              type="submit"
              variant="primary"
              loading={pending}
              loadingText="저장 중"
            >
              {exhibit ? '저장' : '등록'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
