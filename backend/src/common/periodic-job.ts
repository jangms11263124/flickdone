export type PeriodicJob = { stop(): Promise<void> };

/**
 * 주기 작업 (견적 만료·기록 정리). firstMs 뒤 한 번, 그 뒤 everyMs마다 run을 부른다.
 * 앞 회차가 끝나지 않았으면 그 회차는 건너뛰고, 오류는 onError로 넘긴 뒤 다음 회차를 그대로 돈다
 */
export function startPeriodicJob(
  run: () => Promise<unknown>,
  onError: (error: unknown) => void,
  { firstMs, everyMs }: { firstMs: number; everyMs: number },
): PeriodicJob {
  let running: Promise<unknown> | undefined;
  const tick = () => {
    // run이 Promise를 돌려주기 전에 던져도 타이머 밖으로 새어 서버가 죽지 않게
    running ??= Promise.resolve()
      .then(run)
      .catch(onError)
      .finally(() => {
        running = undefined;
      });
  };
  // 배포가 주기보다 잦아도 돌도록 첫 회차는 주기를 기다리지 않는다
  let timer = setTimeout(() => {
    tick();
    timer = setInterval(tick, everyMs);
  }, firstMs);
  return {
    /** 타이머를 끄고 하던 회차는 마친다 (DB 연결이 닫히기 전에) */
    async stop() {
      clearTimeout(timer);
      await running;
    },
  };
}
