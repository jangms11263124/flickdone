import type { FileAnalysis, FileDetails } from '@/features/files/api/files-api';

export const previewFile: FileDetails = {
  fileId: 'fil_1',
  kind: 'MODEL',
  format: 'OBJ',
  fileName: 'part.obj',
  sizeBytes: 1024,
  unit: 'INCH',
  status: 'UPLOADED',
  rejectReason: null,
  deletedAt: null,
  createdAt: '2026-11-05T00:00:00Z',
  analysis: { status: 'SUCCEEDED', failureReason: null },
};
export const previewAnalysis: FileAnalysis = {
  status: 'SUCCEEDED',
  attempts: 1,
  failureReason: null,
  measuredTarget: 'ORIGINAL',
  repairStatus: 'NOT_NEEDED',
  bboxMm: { x: 50.8, y: 25.4, z: 12.7 },
  volumeMm3: 1000,
  surfaceAreaMm2: 100,
  overhangRatio: 0.1,
  isWatertight: true,
  isManifold: true,
  hasSelfIntersection: false,
  computable: true,
  notice: null,
  canRetry: false,
};
export const previewDownload = (
  source: 'PREVIEW' | 'ORIGINAL' = 'PREVIEW',
) => ({
  url: 'https://storage.example.test/preview',
  expiresAt: new Date(Date.now() + 300_000).toISOString(),
  source,
});
