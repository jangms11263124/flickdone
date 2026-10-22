import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { ROOT } from './assets.js';
import { makeServer } from './http.js';
import { QwenProvider } from './model.js';
import { IntakeService } from './service.js';
import { Store } from './store.js';

mkdirSync(resolve(ROOT, 'data'), { recursive: true });
const store = new Store(resolve(ROOT, 'data/drafts.sqlite'));
const service = new IntakeService(store, new QwenProvider());
const port = Number(process.env.AI_MVP_PORT ?? 4317);
const server = makeServer(service);
server.listen(port, '127.0.0.1', () =>
  console.log(
    `AI 연결 예제: http://127.0.0.1:${port} · 모델 호출 ${service.provider.enabled ? '켜짐' : '꺼짐'}`,
  ),
);
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () =>
    server.close(() => {
      store.close();
      process.exit(0);
    }),
  );
