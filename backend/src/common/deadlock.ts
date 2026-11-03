function isDeadlock(error: unknown): boolean {
  // Drizzle 오류가 감싼 PostgreSQL 원인도 확인한다. 다른 실패는 자동 재시도하지 않는다.
  for (
    let depth = 0;
    depth < 5 && error && typeof error === 'object';
    depth++
  ) {
    const cause = error as { code?: unknown; cause?: unknown };
    if (cause.code === '40P01') return true;
    error = cause.cause;
  }
  return false;
}

/** 교착(40P01)이면 트랜잭션 전체를 한 번만 다시 한다 (docs/erd.md 1.5) */
export async function retryOnceOnDeadlock<T>(
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!isDeadlock(error)) throw error;
    return run();
  }
}
