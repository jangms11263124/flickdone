import type { ReactNode } from 'react';

/**
 * 요약·추이 조회 실패 안내의 내용. 권한(403)·조건(400) 오류는 다시 시도해도 같아 문구만 보이고,
 * 그 밖의 실패는 다시 시도 버튼(retry)을 함께 보인다. 감싸는 role="alert" 상자는 부르는 쪽이 둔다.
 */
export function StatsLoadError({
  error,
  copy,
  retry,
}: Readonly<{
  error: { forbidden: boolean; invalid: boolean };
  copy: { forbidden: string; invalid: string; failed: string };
  retry: ReactNode;
}>) {
  if (error.forbidden) return <p>{copy.forbidden}</p>;
  if (error.invalid) return <p>{copy.invalid}</p>;
  return (
    <>
      <p>{copy.failed}</p>
      {retry}
    </>
  );
}
