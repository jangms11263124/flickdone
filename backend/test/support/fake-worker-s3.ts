import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FakeObjectStorage } from './fake-object-storage';

/** 서명은 검증하지 않는 로컬 S3 시험 대역. Python boto3와 Nest 가짜 저장소가 같은 바이트를 읽는다. */
export async function fakeWorkerS3(storage: FakeObjectStorage) {
  const server = createServer((req, res) => {
    const key = decodeURIComponent(
      new URL(req.url ?? '/', 'http://localhost').pathname,
    )
      .split('/')
      .slice(2)
      .join('/');
    if (req.method === 'PUT') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const bytes = Buffer.concat(chunks);
        storage.put(
          key,
          bytes.length,
          req.headers['content-type'] ?? null,
          bytes,
        );
        res.writeHead(200, { ETag: '"test"' }).end();
      });
      return;
    }
    const object = storage.objects.get(key);
    if (!object?.bytes) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      'Content-Length': object.bytes.length,
      'Content-Type': object.contentType ?? 'application/octet-stream',
    });
    res.end(req.method === 'HEAD' ? undefined : object.bytes);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    endpoint: `http://127.0.0.1:${port}`,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}
