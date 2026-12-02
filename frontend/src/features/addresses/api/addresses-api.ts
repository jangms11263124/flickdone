import { apiRequest } from '@/lib/api';
import type { ApiRequestBody, ApiResponse } from '@/shared/types/api';

/** 저장한 배송지 목록 (docs/api.md 2장 배송지). 기본 배송지가 맨 앞이다 */
export type AddressBook = ApiResponse<'/me/addresses', 'get'>;
export type SavedAddress = AddressBook['items'][number];
export type CreateAddressBody = ApiRequestBody<'/me/addresses', 'post'>;
export type UpdateAddressBody = ApiRequestBody<
  '/me/addresses/{addressId}',
  'patch'
>;

const addressPath = (addressId: string) =>
  `/me/addresses/${encodeURIComponent(addressId)}`;

/** 내 배송지 목록 (GET /me/addresses) */
export function fetchAddresses(signal?: AbortSignal): Promise<AddressBook> {
  return apiRequest<AddressBook>('/me/addresses', { signal });
}

/** 배송지 추가 (POST /me/addresses). 10개를 넘으면 409 ADDRESS_LIMIT_REACHED */
export function createAddress(body: CreateAddressBody): Promise<SavedAddress> {
  return apiRequest<SavedAddress>('/me/addresses', { method: 'POST', body });
}

/** 배송지 수정 · 기본 지정 (PATCH /me/addresses/{addressId}). 보낸 항목만 바꾼다 */
export function updateAddress(
  addressId: string,
  body: UpdateAddressBody,
): Promise<SavedAddress> {
  return apiRequest<SavedAddress>(addressPath(addressId), {
    method: 'PATCH',
    body,
  });
}

/** 배송지 삭제 (DELETE /me/addresses/{addressId}, 204) */
export function deleteAddress(addressId: string): Promise<void> {
  return apiRequest<void>(addressPath(addressId), { method: 'DELETE' });
}
