/**
 * 말로 만들기(베타) 입구를 열지. 결과 등록 · 미리보기 주소 API(S15P31D110-175)와 말로 고치기 원본 sourceJobId(계약 8.2)가
 * 없는 동안 입구는 '준비 중'으로 막고(해석은 -177로 있음),
 * 개발 서버에서 frontend/.env.local에 NEXT_PUBLIC_MODEL_JOBS_PREVIEW=1을 넣었을 때만 연다(가짜 API로 확인용).
 * 운영 빌드(NODE_ENV=production)에서는 값과 상관없이 늘 막는다.
 * 기본값은 process.env.X를 그대로 써야 Next가 빌드 때 값을 넣는다
 */
export function modelJobsPreviewEnabled(
  nodeEnv: string | undefined = process.env.NODE_ENV,
  flag: string | undefined = process.env.NEXT_PUBLIC_MODEL_JOBS_PREVIEW,
): boolean {
  return nodeEnv !== 'production' && flag === '1';
}
