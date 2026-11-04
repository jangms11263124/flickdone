import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
    environment: 'node',
    // *.test-d.ts는 실행하지 않고 TypeScript 타입 검사로 확인한다 (API 타입 도우미 등)
    typecheck: { enabled: true, include: ['src/**/*.test-d.ts'] },
  },
});
