/**
 * 말로 만들기(베타) 입구를 열지. 해석(-177) · 결과 등록 · 미리보기 주소(-175) · 말로 고치기 원본 sourceJobId(-178)는 BE에 모두 있지만
 * 02 입력창 · 모델 칸에 잇기(S15P31D110-236) 전이라 입구는 '준비 중'으로 막고,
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
