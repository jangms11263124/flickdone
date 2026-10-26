import { Controller, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CurrentUser, RequireRoles, type AuthUser } from '../auth/auth.guard';
import { ApiErrors, openApiSchema } from '../common/openapi';
import { FileAnalysisService } from './file-analysis.service';
import { analysisResponseSchema } from './files.schema';

/** docs/api.md 3장 운영자 재분석 (워커 수정 후 등) */
@ApiTags('파일')
@ApiBearerAuth()
@Controller('admin/files')
export class AdminFilesController {
  constructor(private readonly analysis: FileAnalysisService) {}

  @Post(':fileId/reanalyze')
  @RequireRoles('OPERATOR', 'ADMIN')
  @HttpCode(202)
  @ApiResponse({
    status: 202,
    description: '결과와 상관없이 새 분석 작업(QUEUED)을 만든 뒤의 분석 상태',
    schema: openApiSchema(analysisResponseSchema, 'output'),
  })
  @ApiErrors({
    401: 'LOGIN_REQUIRED · UNAUTHORIZED',
    403: 'FORBIDDEN',
    404: 'NOT_FOUND (없는 파일·사양서)',
    409: 'ANALYSIS_NOT_RETRYABLE (업로드 완료 전) · ANALYSIS_IN_PROGRESS',
    410: 'FILE_DELETED',
  })
  reanalyze(@CurrentUser() user: AuthUser, @Param('fileId') fileId: string) {
    return this.analysis.adminReanalyze(user, fileId);
  }
}
