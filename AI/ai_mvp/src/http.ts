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
const staticAssets = new Map([
  ['/', { file: 'web/index.html', contentType: 'text/html; charset=utf-8' }],
  [
    '/app.js',
    { file: 'dist/web/app.js', contentType: 'text/javascript; charset=utf-8' },
  ],
  [
    '/style.css',
    { file: 'web/style.css', contentType: 'text/css; charset=utf-8' },
  ],
]);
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
      validateLocalRequest(request);
      const path = new URL(request.url ?? '/', 'http://localhost').pathname;
      const asset = staticAssets.get(path);
      if (request.method === 'GET' && asset) {
        const content = await readFile(resolve(ROOT, asset.file));
        response.writeHead(200, {
          'Content-Type': asset.contentType,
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
        createQuote(service, await body(request), response);
        return;
      }
      const route = /^\/api\/v1\/quotes\/(Q-\d{6}-\d{4,})(?:\/(.*))?$/.exec(
        path,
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
      const draft = await dispatchQuote(
        service,
        quoteNo,
        version,
        action,
        input,
        request.method,
      );
      send(response, 200, draft);
    } catch (error) {
      sendFailure(response, error);
    }
  });
}

function sendFailure(response: ServerResponse, error: unknown): void {
  const known = error instanceof AppError;
  send(response, known ? error.status : 500, {
    error: {
      code: known ? error.code : 'INTERNAL_ERROR',
      message: known ? error.message : '요청을 처리할 수 없습니다.',
      details: {},
    },
  });
}

async function dispatchQuote(
  service: IntakeService,
  quoteNo: string,
  version: number,
  action: string,
  input: Record<string, unknown>,
  method: string | undefined,
) {
  switch (`${method}:${action}`) {
    case 'POST:interpret':
      return interpretRequest(service, quoteNo, version, input);
    case 'POST:apply-suggestion':
      return applyRequest(service, quoteNo, version, input);
    case 'POST:items':
      return addItemRequest(service, quoteNo, version, input);
    case 'PATCH:':
      return patchDueRequest(service, quoteNo, version, input);
    case 'POST:spec':
      return readSpecRequest(service, quoteNo, version, input);
  }
  if (method === 'POST' && /^candidates\/[^/]+\/bind$/.test(action))
    return bindRequest(service, quoteNo, version, action, input);
  if (method === 'POST' && /^conflicts\/[^/]+\/resolve$/.test(action))
    return resolveRequest(service, quoteNo, version, action, input);
  if (method === 'PATCH' && /^items\/\d+$/.test(action))
    return patchItemRequest(service, quoteNo, version, action, input);
  if (method === 'DELETE' && /^items\/\d+$/.test(action))
    return removeItemRequest(service, quoteNo, version, action);
  throw new AppError(404, 'NOT_FOUND', '경로를 찾을 수 없습니다.');
}

async function interpretRequest(
  service: IntakeService,
  quoteNo: string,
  version: number,
  input: Record<string, unknown>,
) {
  if (
    typeof input.text !== 'string' ||
    (input.answerQuestionIds !== undefined &&
      (!Array.isArray(input.answerQuestionIds) ||
        input.answerQuestionIds.some((id: unknown) => typeof id !== 'string')))
  )
    throw new AppError(
      400,
      'VALIDATION_FAILED',
      '요청문·질문 ID를 확인해주세요.',
    );
  return service.interpret(
    quoteNo,
    version,
    input.text,
    input.answerQuestionIds,
  );
}
function applyRequest(
  service: IntakeService,
  quoteNo: string,
  version: number,
  input: Record<string, unknown>,
) {
  if (typeof input.interpretationId !== 'string')
    throw new AppError(400, 'VALIDATION_FAILED', '제안 ID가 필요합니다.');
  return service.apply(quoteNo, version, input.interpretationId);
}
function bindRequest(
  service: IntakeService,
  quoteNo: string,
  version: number,
  action: string,
  input: Record<string, unknown>,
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
  return service.bindCandidate(
    quoteNo,
    version,
    action.split('/')[1],
    file,
    input.targetItemNo,
  );
}
function resolveRequest(
  service: IntakeService,
  quoteNo: string,
  version: number,
  action: string,
  input: Record<string, unknown>,
) {
  if (typeof input.optionId !== 'string')
    throw new AppError(400, 'OPTION_INVALID', '제시된 대안을 선택해주세요.');
  return service.resolveConflict(
    quoteNo,
    version,
    action.split('/')[1],
    input.optionId,
  );
}
function patchItemRequest(
  service: IntakeService,
  quoteNo: string,
  version: number,
  action: string,
  input: Record<string, unknown>,
) {
  if (
    !input.options ||
    typeof input.options !== 'object' ||
    Array.isArray(input.options)
  )
    throw new AppError(400, 'VALIDATION_FAILED', '옵션 객체가 필요합니다.');
  return service.patchItem(
    quoteNo,
    version,
    Number(action.split('/')[1]),
    input.options as Partial<Options>,
  );
}
function addItemRequest(
  service: IntakeService,
  quoteNo: string,
  version: number,
  input: Record<string, unknown>,
) {
  if (typeof input.fileId !== 'string')
    throw new AppError(400, 'VALIDATION_FAILED', '파일 ID가 필요합니다.');
  return service.addItem(quoteNo, version, input.fileId);
}
function removeItemRequest(
  service: IntakeService,
  quoteNo: string,
  version: number,
  action: string,
) {
  return service.removeItem(quoteNo, version, Number(action.split('/')[1]));
}
function patchDueRequest(
  service: IntakeService,
  quoteNo: string,
  version: number,
  input: Record<string, unknown>,
) {
  if (
    input.requestedDueDate !== null &&
    typeof input.requestedDueDate !== 'string'
  )
    throw new AppError(400, 'VALIDATION_FAILED', '희망 납기를 확인해주세요.');
  return service.patchDue(quoteNo, version, input.requestedDueDate);
}
async function readSpecRequest(
  service: IntakeService,
  quoteNo: string,
  version: number,
  input: Record<string, unknown>,
) {
  if (
    typeof input.fileName !== 'string' ||
    typeof input.dataBase64 !== 'string'
  )
    throw new AppError(400, 'VALIDATION_FAILED', '사양서 파일을 확인해주세요.');
  // Verify the draft before parsing/storing a potentially expensive PDF.
  if (service.store.get(quoteNo).draftVersion !== version)
    throw new AppError(
      409,
      'DRAFT_VERSION_CHANGED',
      '최신 초안을 확인해주세요.',
    );
  const prepared = await prepareSpec(input.fileName, input.dataBase64);
  return service.readSpec(quoteNo, version, prepared.fileId, prepared.images);
}
function createQuote(
  service: IntakeService,
  input: Record<string, unknown>,
  response: ServerResponse,
): void {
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
    throw new AppError(400, 'VALIDATION_FAILED', '기준 시각을 확인해주세요.');
  send(response, 201, service.create(refs, input.referenceDateTime));
}

function validateLocalRequest(request: IncomingMessage): void {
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
}
