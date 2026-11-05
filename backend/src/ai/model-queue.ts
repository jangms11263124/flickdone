/** 같은 Qwen을 쓰는 주문 해석·사양서 전사·3D 해석이 공유하는 프로세스별 FIFO 대기열. */
export class ModelQueue {
  private active = 0;
  private readonly waiting: (() => void)[] = [];
  constructor(
    private readonly limit = 4,
    private readonly waitMs = 60000,
  ) {}

  async run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    if (this.active >= this.limit) {
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', abort);
        };
        const remove = () => {
          const index = this.waiting.indexOf(ready);
          if (index >= 0) this.waiting.splice(index, 1);
          cleanup();
        };
        const ready = () => {
          cleanup();
          resolve();
        };
        const abort = () => {
          remove();
          reject(new Error('MODEL_QUEUE_TIMEOUT'));
        };
        const timer = setTimeout(abort, this.waitMs);
        this.waiting.push(ready);
        signal?.addEventListener('abort', abort, { once: true });
      });
    } else this.active++;
    try {
      signal?.throwIfAborted();
      return await work();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }
}

export const sharedModelQueue = new ModelQueue();
