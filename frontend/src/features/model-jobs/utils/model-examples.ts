import type { NamedExample } from '@/components/chat/example-chips';

/** 말로 만들기 예시 칩 앞 이름 (와이어프레임 GenResult · EditUploaded "이런 것도"). 02 공통 예시 칩(ExampleChips)에 넘긴다 */
export const MODEL_EXAMPLES_LABEL = '이런 것도';

/** 범위가 정해지지 않은 기능이라 이름 뒤에 '시험'을 붙인다 (계약 C6) */
const TRIAL = '시험';

/**
 * 다 만든 모양을 말로 고칠 때의 예시 (와이어프레임 GenResult "이런 것도 · 크기 바꾸기 · 구멍 뚫기 · 고리 크기").
 * 고리가 없는 모양이면 '고리 크기' 대신 '키링 고리 달기'를 둔다(EditUploaded와 같은 이름)
 */
export function modelExamples(keyring: boolean): NamedExample[] {
  return [
    { label: '크기 바꾸기', text: '가장 긴 변을 60mm로 바꿔줘' },
    { label: '구멍 뚫기', text: '윗면 가운데에 지름 5mm 구멍을 뚫어줘' },
    keyring
      ? { label: '고리 크기', text: '고리 구멍을 5mm로 키워줘' }
      : { label: '키링 고리 달기', text: '윗면에 키링 고리를 달아줘' },
  ];
}

/**
 * 올린 파일을 말로 고칠 때의 예시 (와이어프레임 EditUploaded "이런 것도 · 크기 바꾸기 · 키링 고리 달기 · 모양 바꾸기 · 시험").
 * 색 없는 STL · OBJ의 형태 편집은 범위가 정해질 때까지(계약 C6) '시험'을 붙인다.
 * 고른 수정에 이미 고리가 있으면 '키링 고리 달기' 대신 '고리 크기'를 둔다(말로 만들기와 같게)
 */
export function uploadedExamples(keyring: boolean): NamedExample[] {
  return [
    { label: '크기 바꾸기', text: '높이를 40mm로 바꿔줘' },
    keyring
      ? { label: '고리 크기', text: '고리 구멍을 5mm로 키워줘' }
      : { label: '키링 고리 달기', text: '윗면에 키링 고리를 달아줘' },
    { label: '모양 바꾸기', text: '모서리를 둥글게 다듬어줘', note: TRIAL },
  ];
}
