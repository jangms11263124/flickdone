'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { CircleCheck, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { RetryAlert } from '@/features/quotes/components/retry-alert';
import { updateAddress, type SavedAddress } from '../api/addresses-api';
import { useAddressBook } from '../hooks/use-address-book';
import { ADDRESS_MESSAGES, addressName } from '../utils/address-form';
import {
  AddressFormDialog,
  type AddressFormTarget,
} from './address-form-dialog';
import { AddressSummary } from './address-summary';
import { DeleteAddressDialog } from './delete-address-dialog';

/** 마쳤다는 표시를 두는 시간 (내 정보 '저장했어요'와 같다) */
const NOTICE_VISIBLE_MS = 4000;

/**
 * 내 정보의 배송지 카드: 저장한 배송지를 보고 추가 · 수정 · 삭제하고 기본 배송지를 정한다 (docs/api.md 2장 배송지).
 * 주문할 때(05-3) 기본 배송지가 미리 채워지고 '배송지 목록'에서 골라 쓴다. 주문에는 그때 값이 복사돼 여기서 고쳐도 지난 주문은 그대로다.
 * 줄은 카드 안에서 구분선으로 나누고(docs/ui-rules.md 4.4), 줄의 행동은 글자 버튼 · 휴지통으로 낮춘다(2.2 · 2.17)
 */
export function AddressBookCard() {
  const titleId = useId();
  const { state, reload, refresh } = useAddressBook();
  const [form, setForm] = useState<AddressFormTarget | null>(null);
  const [deleting, setDeleting] = useState<SavedAddress | null>(null);
  const [notice, setNotice] = useState('');
  // 기본으로 지정하는 중인 배송지 · 그 실패 안내
  const [defaulting, setDefaulting] = useState<string | null>(null);
  const [defaultError, setDefaultError] = useState<string | null>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  // 지워서 닫힌 확인 창은 연 휴지통이 없어져 '배송지 추가'로 포커스를 보낸다
  const deleted = useRef(false);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), NOTICE_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const book = state.status === 'ready' ? state.data : null;
  const count = book?.items.length ?? 0;
  const full = book !== null && count >= book.limit;

  const makeDefault = async (address: SavedAddress, button: HTMLElement) => {
    if (defaulting) return;
    setDefaulting(address.addressId);
    setDefaultError(null);
    try {
      await updateAddress(address.addressId, { isDefault: true });
      // 누른 버튼은 기본 배송지가 되면 사라진다. 같은 줄의 '수정'으로 포커스를 옮겨 둔다 (docs/ui-rules.md 10.2)
      const active = document.activeElement;
      if (!active || active === document.body || active === button)
        listRef.current
          ?.querySelector<HTMLElement>(
            `[data-address-edit="${CSS.escape(address.addressId)}"]`,
          )
          ?.focus();
      await refresh();
      setNotice('기본 배송지를 바꿨어요');
    } catch {
      // 그사이 없어진 배송지일 수 있어 목록을 맞춘다
      await refresh();
      setDefaultError(ADDRESS_MESSAGES.defaultFailed);
    } finally {
      setDefaulting(null);
    }
  };

  return (
    <section
      aria-labelledby={titleId}
      className="grid gap-4 rounded-card border border-border bg-card p-4 md:p-6"
    >
      <div className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-2">
        <h2 id={titleId} className="mr-auto text-title font-semibold">
          배송지
          {book !== null && count > 0 && (
            <span className="ml-2 font-normal text-muted-foreground tabular-nums">
              <span className="sr-only">저장한 배송지 </span>
              {count}/{book.limit}
            </span>
          )}
        </h2>
        {notice && (
          <p
            aria-hidden="true"
            className="inline-flex items-center gap-1.5 text-label text-success"
          >
            <CircleCheck className="size-4" />
            {notice}
          </p>
        )}
        <Button
          ref={addButtonRef}
          variant="secondary"
          size="sm"
          disabled={book === null || full}
          onClick={() => setForm({ mode: 'create' })}
        >
          배송지 추가
        </Button>
      </div>
      {/* 처음부터 있는 알림 영역. 새로 그린 문구는 화면 읽기 프로그램이 놓칠 수 있다 (docs/ui-rules.md 10.4) */}
      <output className="sr-only">
        {state.status === 'loading' ? '배송지를 불러오는 중' : notice}
      </output>

      {state.status === 'loading' && (
        <p aria-hidden="true" className="text-label text-muted-foreground">
          불러오는 중
        </p>
      )}
      {state.status === 'error' && (
        <RetryAlert
          message={ADDRESS_MESSAGES.loadFailed}
          actionLabel="다시 불러오기"
          onRetry={reload}
        />
      )}
      {book !== null && count === 0 && (
        <p className="text-body text-muted-foreground">
          저장한 배송지가 없어요.
        </p>
      )}
      {full && (
        <p className="text-label text-muted-foreground">
          배송지는 {book.limit}개까지 저장할 수 있어요.
        </p>
      )}
      {defaultError && (
        <p role="alert" className="text-label text-pretty text-danger">
          {defaultError}
        </p>
      )}
      {book !== null && count > 0 && (
        <ul ref={listRef} className="divide-y divide-border">
          {book.items.map((address) => {
            const name = addressName(address);
            return (
              <li
                key={address.addressId}
                className="grid gap-1 py-4 first:pt-0 last:pb-0 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start sm:gap-3"
              >
                <AddressSummary address={address} />
                {/* 글자 버튼의 안쪽 여백만큼 당겨 글자 끝을 카드 안 글자선에 맞춘다 */}
                <div className="flex flex-wrap items-center max-sm:-ml-3 sm:-mr-3 sm:justify-end">
                  {!address.isDefault && (
                    <Button
                      variant="quiet"
                      size="sm"
                      className="px-3"
                      loading={defaulting === address.addressId}
                      disabled={defaulting !== null}
                      aria-label={`${name} 기본 배송지로 지정`}
                      onClick={(event) =>
                        void makeDefault(address, event.currentTarget)
                      }
                    >
                      기본으로 지정
                    </Button>
                  )}
                  <Button
                    variant="quiet"
                    size="sm"
                    className="px-3"
                    data-address-edit={address.addressId}
                    aria-label={`${name} 수정`}
                    onClick={() => setForm({ mode: 'edit', address })}
                  >
                    수정
                  </Button>
                  <Button
                    variant="quiet"
                    size="icon"
                    aria-label={`${name} 삭제`}
                    onClick={() => setDeleting(address)}
                  >
                    <Trash2 aria-hidden="true" className="size-5" />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <AddressFormDialog
        target={form}
        count={count}
        limit={book?.limit ?? 0}
        onOpenChange={(open) => {
          if (!open) setForm(null);
        }}
        onSaved={async () => {
          await refresh();
          setDefaultError(null);
          setForm(null);
          setNotice('저장했어요');
        }}
        onGone={() => {
          refresh();
        }}
      />
      <DeleteAddressDialog
        address={deleting}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        onDeleted={async () => {
          await refresh();
          deleted.current = true;
          setDefaultError(null);
          setDeleting(null);
          setNotice('삭제했어요');
        }}
        onCloseAutoFocus={(event) => {
          if (!deleted.current) return;
          deleted.current = false;
          event.preventDefault();
          addButtonRef.current?.focus();
        }}
      />
    </section>
  );
}
