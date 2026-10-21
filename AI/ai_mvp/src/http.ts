import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  AppError,
  CONTRACT_VERSION,
  type Options,
  type FileRef,
} from './contracts.js';
import { policy, ROOT } from './assets.js';
import { IntakeService } from './service.js';
import { prepareSpec } from './spec-files.js';

export const demoFiles: FileRef[] = [
  { fileId: 'fil_sample_002', fileName: 'SHP-002_block.stl', unit: 'MM' },
  { fileId: 'fil_sample_003', fileName: 'SHP-003_block.stl', unit: 'MM' },
];
async function body(
  request: IncomingMessage,
): Promise<Record<string, unknown>> {
  if (!request.headers['content-type']?.startsWith('application/json'))
    throw new AppError(415, 'JSON_REQUIRED', 'JSON 형식으로 요청해주세요.');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 28 * 1024 * 1024)
      throw new AppError(413, 'FILE_TOO_LARGE', '요청 크기를 줄여주세요.');
    chunks.push(chunk);
  }
  let result: unknown;
  try {
    result = JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw new AppError(400, 'VALIDATION_FAILED', 'JSON을 읽을 수 없습니다.');
  }
  if (!result || typeof result !== 'object' || Array.isArray(result))
    throw new AppError(400, 'VALIDATION_FAILED', 'JSON 객체가 필요합니다.');
  return result as Record<string, unknown>;
}
function send(response: ServerResponse, status: number, data: unknown): void {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(data));
}
export function makeServer(service: IntakeService) {
  return createServer(async (request, response) => {
    try {
      const host = request.headers.host ?? '';
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host))
        throw new AppError(403, 'LOCAL_ONLY', '로컬 연결만 허용합니다.');
      const origin = request.headers.origin;
      if (origin && origin !== `http://${host}`)
        throw new AppError(
          403,
          'ORIGIN_NOT_ALLOWED',
          '이 화면에서 시작한 요청만 허용합니다.',
        );
      const path = new URL(request.url ?? '/', 'http://localhost').pathname;
      if (
        request.method === 'GET' &&
        ['/', '/app.js', '/style.css'].includes(path)
      ) {
        const file =
          path === '/'
            ? resolve(ROOT, 'web/index.html')
            : path === '/app.js'
              ? resolve(ROOT, 'dist/web/app.js')
              : resolve(ROOT, 'web/style.css');
        const content = await readFile(file);
        response.writeHead(200, {
          'Content-Type':
            path === '/'
              ? 'text/html; charset=utf-8'
              : path.endsWith('.js')
                ? 'text/javascript; charset=utf-8'
                : 'text/css; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy':
            "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'",
        });
        response.end(content);
        return;
      }
      if (request.method === 'GET' && path === '/api/v1/meta') {
        send(response, 200, {
          contractVersion: CONTRACT_VERSION,
          modelEnabled: service.provider.enabled,
          demoFiles,
          materials: policy.materials,
          finishes: policy.finishes.filter((f) =>
            ['SANDING', 'PAINTING', 'CLEAR_COAT'].includes(f.code),
          ),
          scope: 'LOCAL_INTEGRATION_DEMO',
          geometryEvaluated: false,
        });
        return;
      }
      if (request.method === 'POST' && path === '/api/v1/quotes') {
        const input = await body(request);
        if (
          !Array.isArray(input.items) ||
          input.items.some(
            (i: unknown) =>
              !i ||
              typeof i !== 'object' ||
              !('fileId' in i) ||
              !demoFiles.some((f) => f.fileId === i.fileId),
          )
        )
          throw new AppError(
            400,
            'FILE_NOT_ATTACHED',
            '예제에 등록된 파일을 선택해주세요.',
          );
        const refs = (input.items as { fileId: string }[]).map(
          (i) => demoFiles.find((f) => f.fileId === i.fileId)!,
        );
        if (
          input.referenceDateTime !== undefined &&
          typeof input.referenceDateTime !== 'string'
        )
          throw new AppError(
            400,
            'VALIDATION_FAILED',
            '기준 시각을 확인해주세요.',
          );
        send(response, 201, service.create(refs, input.referenceDateTime));
        return;
      }
      const route = path.match(
        /^\/api\/v1\/quotes\/(Q-\d{6}-\d{4,})(?:\/(.*))?$/,
      );
      if (!route)
        throw new AppError(404, 'NOT_FOUND', '경로를 찾을 수 없습니다.');
      const [, quoteNo, action = ''] = route;
      if (request.method === 'GET' && !action) {
        send(response, 200, service.store.get(quoteNo));
        return;
      }
      const input = await body(request);
      const version = input.baseDraftVersion;
      if (
        typeof version !== 'number' ||
        !Number.isSafeInteger(version) ||
        version < 1
      )
        throw new AppError(400, 'VALIDATION_FAILED', '초안 버전이 필요합니다.');
      let draft;
      if (request.method === 'POST' && action === 'interpret') {
        if (
          typeof input.text !== 'string' ||
          (input.answerQuestionIds !== undefined &&
            (!Array.isArray(input.answerQuestionIds) ||
              input.answerQuestionIds.some(
                (id: unknown) => typeof id !== 'string',
              )))
        )
          throw new AppError(
            400,
            'VALIDATION_FAILED',
            '요청문·질문 ID를 확인해주세요.',
          );
        draft = await service.interpret(
          quoteNo,
          version,
          input.text,
          input.answerQuestionIds as string[] | undefined,
        );
      } else if (request.method === 'POST' && action === 'apply-suggestion') {
        if (typeof input.interpretationId !== 'string')
          throw new AppError(400, 'VALIDATION_FAILED', '제안 ID가 필요합니다.');
        draft = service.apply(quoteNo, version, input.interpretationId);
      } else if (
        request.method === 'POST' &&
        /^candidates\/[^/]+\/bind$/.test(action)
      ) {
        const file = demoFiles.find((entry) => entry.fileId === input.fileId);
        if (
          !file ||
          (input.targetItemNo !== undefined &&
            (typeof input.targetItemNo !== 'number' ||
              !Number.isSafeInteger(input.targetItemNo) ||
              input.targetItemNo < 1))
        )
          throw new AppError(
            400,
            'FILE_NOT_ATTACHED',
            '등록된 파일과 연결할 품목을 선택해주세요.',
          );
        draft = service.bindCandidate(
          quoteNo,
          version,
          action.split('/')[1],
          file,
          input.targetItemNo as number | undefined,
        );
      } else if (
        request.method === 'POST' &&
        /^conflicts\/[^/]+\/resolve$/.test(action)
      ) {
        if (typeof input.optionId !== 'string')
          throw new AppError(
            400,
            'OPTION_INVALID',
            '제시된 대안을 선택해주세요.',
          );
        draft = service.resolveConflict(
          quoteNo,
          version,
          action.split('/')[1],
          input.optionId,
        );
      } else if (request.method === 'PATCH' && /^items\/\d+$/.test(action)) {
        if (
          !input.options ||
          typeof input.options !== 'object' ||
          Array.isArray(input.options)
        )
          throw new AppError(
            400,
            'VALIDATION_FAILED',
            '옵션 객체가 필요합니다.',
          );
        draft = service.patchItem(
          quoteNo,
          version,
          Number(action.split('/')[1]),
          input.options as Partial<Options>,
        );
      } else if (request.method === 'POST' && action === 'items') {
        if (typeof input.fileId !== 'string')
          throw new AppError(400, 'VALIDATION_FAILED', '파일 ID가 필요합니다.');
        draft = service.addItem(quoteNo, version, input.fileId);
      } else if (request.method === 'DELETE' && /^items\/\d+$/.test(action)) {
        draft = service.removeItem(
          quoteNo,
          version,
          Number(action.split('/')[1]),
        );
      } else if (request.method === 'PATCH' && !action) {
        if (
          input.requestedDueDate !== null &&
          typeof input.requestedDueDate !== 'string'
        )
          throw new AppError(
            400,
            'VALIDATION_FAILED',
            '희망 납기를 확인해주세요.',
          );
        draft = service.patchDue(quoteNo, version, input.requestedDueDate);
      } else if (request.method === 'POST' && action === 'spec') {
        if (
          typeof input.fileName !== 'string' ||
          typeof input.dataBase64 !== 'string'
        )
          throw new AppError(
            400,
            'VALIDATION_FAILED',
            '사양서 파일을 확인해주세요.',
          );
        // Verify the draft before parsing/storing a potentially expensive PDF.
        if (service.store.get(quoteNo).draftVersion !== version)
          throw new AppError(
            409,
            'DRAFT_VERSION_CHANGED',
            '최신 초안을 확인해주세요.',
          );
        const prepared = await prepareSpec(input.fileName, input.dataBase64);
        draft = await service.readSpec(
          quoteNo,
          version,
          prepared.fileId,
          prepared.images,
        );
      } else throw new AppError(404, 'NOT_FOUND', '경로를 찾을 수 없습니다.');
      send(response, 200, draft);
    } catch (error) {
      const known = error instanceof AppError;
      send(response, known ? error.status : 500, {
        error: {
          code: known ? error.code : 'INTERNAL_ERROR',
          message: known ? error.message : '요청을 처리할 수 없습니다.',
          details: {},
        },
      });
    }
  });
}
