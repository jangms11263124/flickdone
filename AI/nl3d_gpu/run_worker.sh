#!/usr/bin/env bash
# 종료 코드 75(CUDA 문맥 오류)만 재시작한다. 설정 오류·정상 종료는 반복하지 않는다.
set -u
cd -- "$(dirname -- "${BASH_SOURCE[0]}")" || exit 2
worker_pid=""
stop_requested=0
forward_stop() {
  stop_requested=1
  if [[ -n "$worker_pid" ]] && kill -0 "$worker_pid" 2>/dev/null; then
    kill -TERM "$worker_pid" 2>/dev/null || true
  fi
}
trap forward_stop INT TERM
while [[ "$stop_requested" -eq 0 ]]; do
  python -m nl3d_gpu.worker "$@" &
  worker_pid=$!
  while true; do
    wait "$worker_pid"
    code=$?
    # 신호로 wait만 중단됐으면 작업을 마치는 자식의 실제 종료까지 다시 기다린다.
    if ! kill -0 "$worker_pid" 2>/dev/null; then break; fi
  done
  worker_pid=""
  if [[ "$stop_requested" -ne 0 ]]; then exit 0; fi
  if [[ "$code" -ne 75 ]]; then exit "$code"; fi
  # 표준 출력용 한 줄. 수집 파일에는 직전 프로세스의 WORKER_STOPPED(exitCode 75)가 남는다.
  printf '{"say": "GPU 실행 환경 오류로 워커를 3초 뒤 다시 시작", "time": "%s", "level": "WARN", "jobId": "", "attempt": "", "stage": null, "result": "PROCESS_RESTARTING", "seconds": 0}\n' "$(date +%Y-%m-%dT%H:%M:%S%z)"
  sleep 3
done
exit 0
