import type { NamedExample } from '@/components/chat/example-chips';
import type { KeyringKind } from './plan-draft';

/** 말로 만들기 예시 칩 앞 이름 (와이어프레임 GenResult · EditUploaded "이런 것도"). 02 공통 예시 칩(ExampleChips)에 넘긴다 */
export const MODEL_EXAMPLES_LABEL = '이런 것도';

/** 범위가 정해지지 않은 기능이라 이름 뒤에 '시험'을 붙인다 (계약 C6) */
const TRIAL = '시험';

/**
 * 키링 예시 하나. 키링이 없으면 '키링 구멍 뚫기'(자리는 서버가 정해 면을 적지 않는다, S15P31D110-371).
 * 키링이 있는 모양은 두지 않는다: 키링 구멍은 바꿀 치수가 없고, 예전 고리의 '고리 크기'는 해석 r5가
 * 키링 구멍으로 읽어 구멍을 하나 더 내게 된다
 */
function keyringExamples(keyring: KeyringKind | null): NamedExample[] {
  switch (keyring) {
    case null:
      return [{ label: '키링 구멍 뚫기', text: '키링 달 수 있게 해줘' }];
    case 'LOOP':
    case 'HOLE':
      return [];
  }
}

/**
 * 다 만든 모양을 말로 고칠 때의 예시 (와이어프레임 GenResult "이런 것도 · 크기 바꾸기 · 구멍 뚫기 · 고리 크기",
 * 고리 크기는 키링 구멍으로 바꾸며 뺐다).
 * keyring: 모양에 든 키링 종류(model-versions keyringKind). 키링 칩은 keyringExamples를 따른다(EditUploaded와 같은 이름)
 */
export function modelExamples(keyring: KeyringKind | null): NamedExample[] {
  return [
    { label: '크기 바꾸기', text: '가장 긴 변을 60mm로 바꿔줘' },
    { label: '구멍 뚫기', text: '윗면 가운데에 지름 5mm 구멍을 뚫어줘' },
    ...keyringExamples(keyring),
  ];
}

/**
 * 올린 파일을 말로 고칠 때의 예시 (와이어프레임 EditUploaded "이런 것도 · 크기 바꾸기 · 키링 고리 달기 · 모양 바꾸기 · 시험").
 * 색 없는 STL · OBJ의 형태 편집은 범위가 정해질 때까지(계약 C6) '시험'을 붙인다.
 * 키링 칩은 고른 수정의 키링 종류에 따라 keyringExamples를 따른다(말로 만들기와 같게)
 */
export function uploadedExamples(keyring: KeyringKind | null): NamedExample[] {
  return [
    { label: '크기 바꾸기', text: '높이를 40mm로 바꿔줘' },
    ...keyringExamples(keyring),
    { label: '모양 바꾸기', text: '모서리를 둥글게 다듬어줘', note: TRIAL },
  ];
}
