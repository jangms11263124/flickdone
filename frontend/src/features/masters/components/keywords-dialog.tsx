'use client';

import { useId, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { Policy } from '../api/masters-api';
import {
  addKeyword,
  changedKeywordsFormFields,
  KEYWORD_LIMITS,
  KEYWORDS_FIELD_LABEL,
  KEYWORDS_SERVER_FIELDS,
  keywordsToForm,
  validateKeywordsForm,
  type KeywordList,
  type KeywordsForm,
} from '../utils/keywords-form';
import { GroupFieldset } from './form-parts';
import { SettingDialog } from './setting-dialog';

type KeywordsDialogProps = {
  policy: Policy;
  onClose: () => void;
  onSaved: (policy: Policy, message: string) => void;
  onConflict: () => void;
};

/**
 * 주의 · 금지 키워드(REVIEW) 수정 (F4-06, S15P31D110-84).
 * 고객이 쓴 글과 사양서 해석 결과에 이 글자가 들어 있으면(공백 · 대소문자 무시) 주의 키워드는 운영자 검토, 금지 키워드는 반려만 할 수 있는 검토가 된다.
 */
export function KeywordsDialog({
  policy,
  onClose,
  onSaved,
  onConflict,
}: Readonly<KeywordsDialogProps>) {
  const initial = policy.settings.REVIEW;
  return (
    <SettingDialog
      policy={policy}
      settingKey="REVIEW"
      title="주의 · 금지 키워드 수정"
      description="견적을 받을 때 고객이 쓴 글과 사양서에서 찾는 글자예요. 저장하면 새 정책 버전이 만들어지고 이후 견적 판정에 바로 반영돼요."
      initial={keywordsToForm(initial)}
      validate={(form) => validateKeywordsForm(form, initial)}
      changedFields={changedKeywordsFormFields}
      fieldLabel={KEYWORDS_FIELD_LABEL}
      focusOrder={['keywords', 'prohibitedKeywords']}
      serverFields={KEYWORDS_SERVER_FIELDS}
      successMessage="주의 · 금지 키워드를 수정했어요."
      onClose={onClose}
      onSaved={onSaved}
      onConflict={onConflict}
    >
      {({ form, errors, update }) => (
        <>
          <KeywordEditor
            list="keywords"
            legend="주의 키워드"
            description="들어 있으면 운영자가 확인해요. 의료 · 식품 · 인증처럼 확인이 필요한 말을 적어요."
            form={form}
            error={errors.keywords}
            onChange={(patch) => update(patch, ['keywords'])}
          />
          <KeywordEditor
            list="prohibitedKeywords"
            legend="금지 키워드"
            description="들어 있으면 운영자가 반려만 할 수 있어요. 총기 · 무기처럼 만들 수 없는 것을 적어요."
            form={form}
            error={errors.prohibitedKeywords}
            onChange={(patch) => update(patch, ['prohibitedKeywords'])}
          />
        </>
      )}
    </SettingDialog>
  );
}

const LISTS = {
  keywords: {
    draft: 'draftKeyword',
    other: 'prohibitedKeywords',
    otherName: '금지 키워드',
  },
  prohibitedKeywords: {
    draft: 'draftProhibited',
    other: 'keywords',
    otherName: '주의 키워드',
  },
} as const satisfies Record<
  KeywordList,
  { draft: keyof KeywordsForm; other: KeywordList; otherName: string }
>;

function KeywordEditor({
  list,
  legend,
  description,
  form,
  error,
  onChange,
}: Readonly<{
  list: KeywordList;
  legend: string;
  description: string;
  form: KeywordsForm;
  error?: string;
  onChange: (patch: Partial<KeywordsForm>) => void;
}>) {
  const idBase = useId();
  const [draftError, setDraftError] = useState<string>();
  const meta = LISTS[list];
  const words = form[list];
  const draft = form[meta.draft];

  const add = () => {
    const result = addKeyword(words, form[meta.other], draft, meta.otherName);
    if (!result.ok) {
      setDraftError(result.error);
      return;
    }
    setDraftError(undefined);
    onChange({ [list]: result.list, [meta.draft]: '' });
  };

  return (
    <GroupFieldset
      legend={legend}
      description={`${description} 글자를 적고 ‘추가’를 눌러야 목록에 들어가요.`}
      error={error ?? draftError}
      errorId={`${idBase}-error`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Input
          name={list}
          aria-label={`추가할 ${legend}`}
          autoComplete="off"
          className="w-auto min-w-0 flex-1 sm:max-w-72"
          aria-invalid={error || draftError ? true : undefined}
          value={draft}
          onChange={(event) => {
            onChange({ [meta.draft]: event.target.value });
            setDraftError(undefined);
          }}
          onKeyDown={(event) => {
            // 입력 칸에서 Enter는 저장이 아니라 키워드 추가로 쓴다
            if (event.key === 'Enter') {
              event.preventDefault();
              add();
            }
          }}
        />
        <Button size="sm" variant="soft" onClick={add}>
          <Plus aria-hidden="true" />
          추가
        </Button>
        <span className="text-label text-muted-foreground tabular-nums">
          {words.length} / {KEYWORD_LIMITS.count}
        </span>
      </div>

      {words.length === 0 ? (
        <p className="text-label text-muted-foreground">
          등록된 {legend}가 없어요.
        </p>
      ) : (
        <ul aria-label={`등록된 ${legend}`} className="flex flex-wrap gap-2">
          {words.map((word) => (
            <li
              key={word}
              className="flex min-h-9 items-center gap-1 rounded-field border border-input pl-3 text-label"
            >
              <span>{word}</span>
              <Button
                size="icon"
                variant="quiet"
                aria-label={`${word} 삭제`}
                onClick={() =>
                  onChange({ [list]: words.filter((item) => item !== word) })
                }
              >
                <X aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </GroupFieldset>
  );
}
