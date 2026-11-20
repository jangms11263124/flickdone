import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Patch,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBearerAuth,
  ApiBody,
  ApiCookieAuth,
  ApiHeader,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiCreatedResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { CookieOptions, Request, Response } from 'express';
import { z } from 'zod';
import { ApiErrors, openApiSchema } from '../common/openapi';
import { phoneSchema } from '../common/phone';
import { ZodBody } from '../common/validation';
import { normalizeEmail } from './auth-crypto';
import {
  AUTH_AUDIENCE_HEADER,
  PASSWORD_MAX,
  PASSWORD_MIN,
  REFRESH_COOKIE,
  REFRESH_COOKIE_PATH,
  STAFF_REFRESH_COOKIE,
  REFRESH_TOKEN_TTL_SECONDS,
  TRUSTED_DEVICE_TTL_SECONDS,
  WITHDRAWN_EMAIL_DOMAIN,
} from './auth.constants';
import { AccountWithdrawal } from './account-withdrawal';
import {
  AuthGuard,
  CurrentUser,
  RequireRoles,
  type AuthUser,
} from './auth.guard';
import {
  AuthService,
  audienceOfRole,
  type Cookie,
  type LoginAudience,
  type SessionResult,
} from './auth.service';
import { RequireCsrfHeader } from './csrf.guard';

export const emailSchema = z
  .string()
  .transform(normalizeEmail)
  .pipe(
    z
      .email()
      .max(255)
      .refine(
        (email) => !email.endsWith(`@${WITHDRAWN_EMAIL_DOMAIN}`),
        '탈퇴 계정용 주소는 쓸 수 없습니다',
      ),
  )
  .meta({ format: 'email', maxLength: 255 }); // 변환이 있어 문서(input)에 이메일 제약이 빠지지 않게
const password = z.string().min(PASSWORD_MIN).max(PASSWORD_MAX);
const name = z.string().trim().min(1).max(100);
// 주문 받는 분 연락처와 같은 형식. 적은 그대로(하이픈 포함) 저장한다 (2차 QA 24)
const phone = phoneSchema();
// 필수 약관 둘 다 true여야 한다. 동의 시각·버전은 서버가 기록 (S15P31D110-205)
const agreementsSchema = z.object({
  termsOfService: z.literal(true).describe('서비스 이용약관 동의'),
  privacyPolicy: z.literal(true).describe('개인정보 수집·이용 동의'),
});
const signupSchema = z.object({
  email: emailSchema,
  password,
  // 이름 · 연락처는 필수다. 주문 받는 분 · 연락처에 미리 채운다 (2차 QA 24)
  name,
  phone,
  agreements: agreementsSchema,
});
const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(PASSWORD_MAX),
  rememberMe: z
    .boolean()
    .optional()
    .describe(
      '로그인 유지. true면 refresh 쿠키 14일 영속, false·생략이면 세션 쿠키(브라우저 닫으면 삭제)·서버 만료 1일',
    ),
});
const withdrawSchema = z.object({
  password: z.string().min(1).max(PASSWORD_MAX).describe('현재 비밀번호'),
});
const acceptInviteSchema = z.object({
  token: z.string().min(1).max(200).describe('초대 메일 링크의 token'),
  password,
});
// 한 경로가 본문 모양으로 두 동작을 나눈다 (docs/api.md 2장). 두 모양을 섞은 본문은 400
const passwordResetSchema = z.union([
  z.strictObject({ email: emailSchema }).describe('재설정 메일 요청'),
  z
    .strictObject({
      token: z.string().min(1).max(200).describe('재설정 메일 링크의 token'),
      password,
    })
    .describe('새 비밀번호로 변경'),
]);
const updateMeSchema = z
  .strictObject({
    name: name.optional(),
    phone: phone.optional(),
  })
  .refine((body) => Object.keys(body).length > 0, {
    message: '바꿀 항목이 없습니다',
  })
  .describe(
    '보낸 항목만 바꾼다. 이름 · 연락처는 필수라 비울 수 없다(null · 빈 칸은 400, 2차 QA 24)',
  );

// 응답 형식 (문서용이자 e2e에서 실제 응답을 이 스키마로 확인). strict라 문서에 없는 필드가 새면 테스트가 실패
const roleSchema = z.enum(['CUSTOMER', 'OPERATOR', 'ADMIN']);
export const sessionResponseSchema = z.strictObject({
  accessToken: z.string(),
  expiresIn: z.int().describe('초'),
  user: z.strictObject({
    publicId: z.string(),
    email: z.string(),
    role: roleSchema,
    name: z.string().nullable(),
  }),
});
export const refreshResponseSchema = sessionResponseSchema.pick({
  accessToken: true,
  expiresIn: true,
});
export const meResponseSchema = z.strictObject({
  publicId: z.string(),
  email: z.string(),
  role: roleSchema,
  name: z.string().nullable(),
  phone: z.string().nullable(),
});

// httpOnly·Secure·SameSite=Strict (docs/api.md 0장 인증). localhost도 보안 컨텍스트라 Secure 쿠키가 동작한다
const baseCookie: CookieOptions = {
  httpOnly: true,
  secure: true,
  sameSite: 'strict',
};
const refreshCookie: CookieOptions = {
  ...baseCookie,
  path: REFRESH_COOKIE_PATH,
};
/** 그쪽 로그인의 refresh 쿠키 이름. 고객 · 운영자(관리자) 쿠키를 나눠 한 브라우저에서 두 로그인을 함께 유지한다 */
function refreshCookieName(audience: LoginAudience): string {
  return audience === 'backoffice' ? STAFF_REFRESH_COOKIE : REFRESH_COOKIE;
}

/**
 * 요청 헤더(X-Auth-Audience)가 알리는 로그인 쪽. 'backoffice'면 운영자 · 관리자, 'customer'면 고객, 없거나 다른 값이면 null.
 * 갱신 · 로그아웃은 null을 고객으로 본다(헤더 없이 부르던 예전 화면과 같게)
 */
function requestAudience(req: Request): LoginAudience | null {
  const value = req.headers[AUTH_AUDIENCE_HEADER];
  return value === 'backoffice' || value === 'customer' ? value : null;
}

const audienceHeaderDoc = {
  name: 'X-Auth-Audience',
  required: false,
  enum: ['customer', 'backoffice'],
  description:
    '어느 쪽 로그인인지. backoffice면 운영자 · 관리자 refresh 쿠키(refresh_token_staff), 없거나 customer면 고객 쿠키(refresh_token)',
};

/** 로그인 유지면 Max-Age 14일, 아니면 세션 쿠키(브라우저 닫으면 삭제. 세션 복원 기능은 되살릴 수 있다) */
function refreshCookieOptions(rememberMe: boolean): CookieOptions {
  return rememberMe
    ? { ...refreshCookie, maxAge: REFRESH_TOKEN_TTL_SECONDS * 1000 }
    : refreshCookie;
}

/** 가입·로그인·토큰 갱신·로그아웃·초대 수락·비밀번호 재설정·내 정보 (docs/api.md 2장) */
@ApiTags('인증·회원')
@Controller()
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly withdrawal: AccountWithdrawal,
  ) {}

  @Post('auth/signup')
  @RequireCsrfHeader()
  @ApiBody({ schema: openApiSchema(signupSchema) })
  @ApiCreatedResponse({
    description: '가입 후 바로 로그인 상태. refresh·신뢰 기기 쿠키 발급',
    schema: openApiSchema(sessionResponseSchema, 'output'),
  })
  @ApiErrors({
    400: 'VALIDATION_FAILED',
    409: 'EMAIL_ALREADY_EXISTS',
    429: 'RATE_LIMITED (reason: RATE_LIMIT)',
  })
  async signup(
    @Body(new ZodBody(signupSchema)) body: z.infer<typeof signupSchema>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.signup(body, clientIp(req));
    return this.sendSession(res, result);
  }

  @Post('auth/login')
  @HttpCode(200)
  @RequireCsrfHeader()
  @ApiHeader({
    ...audienceHeaderDoc,
    description:
      '로그인 창. 주면 그쪽 계정만 받는다(고객 창에 운영자 · 관리자, 관리자 창에 고객이면 403). 쿠키는 계정 역할 쪽으로 발급',
  })
  @ApiBody({ schema: openApiSchema(loginSchema) })
  @ApiOkResponse({
    description:
      'refresh·신뢰 기기 쿠키 발급. refresh 쿠키는 고객이면 refresh_token, 운영자·관리자면 refresh_token_staff',
    schema: openApiSchema(sessionResponseSchema, 'output'),
  })
  @ApiErrors({
    400: 'VALIDATION_FAILED',
    401: 'INVALID_CREDENTIALS',
    403: 'WRONG_LOGIN_AUDIENCE (details.role: 그 계정의 역할. 쿠키를 주지 않음)',
    429: 'RATE_LIMITED (reason: LOGIN_THROTTLED)',
  })
  async login(
    @Body(new ZodBody(loginSchema)) body: z.infer<typeof loginSchema>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.login(
      body,
      clientIp(req),
      readCookies(req),
      requestAudience(req) ?? undefined,
    );
    return this.sendSession(res, result);
  }

  @Post('auth/refresh')
  @HttpCode(200)
  @ApiCookieAuth('refresh_token')
  @ApiCookieAuth('refresh_token_staff')
  @ApiHeader(audienceHeaderDoc)
  @RequireCsrfHeader()
  @ApiOkResponse({
    description: '새 refresh 쿠키 발급',
    schema: openApiSchema(refreshResponseSchema, 'output'),
  })
  @ApiErrors({ 401: 'UNAUTHORIZED · REFRESH_TOKEN_ROTATED (한 번 다시 시도)' })
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const audience = requestAudience(req) ?? 'customer';
    const cookie = refreshCookieName(audience);
    const result = await this.auth.refresh(readCookies(req)[cookie], audience);
    res.cookie(
      cookie,
      result.refreshToken,
      refreshCookieOptions(result.rememberMe),
    );
    return { accessToken: result.accessToken, expiresIn: result.expiresIn };
  }

  @Post('auth/logout')
  @HttpCode(204)
  @ApiCookieAuth('refresh_token')
  @ApiCookieAuth('refresh_token_staff')
  @ApiHeader(audienceHeaderDoc)
  @RequireCsrfHeader()
  @ApiNoContentResponse({
    description:
      '그쪽(X-Auth-Audience) 로그인 묶음 폐기, 그 쿠키 삭제. 다른 쪽 로그인은 그대로. 쿠키가 없어도 204',
  })
  async logout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    const cookie = refreshCookieName(requestAudience(req) ?? 'customer');
    await this.auth.logout(readCookies(req)[cookie]);
    res.clearCookie(cookie, refreshCookie);
  }

  // 쿠키를 받지도 쓰지도 않아 CSRF 헤더 검사 대상이 아니다 (docs/api.md 0장 인증)
  @Post('auth/accept-invite')
  @HttpCode(204)
  @ApiBody({ schema: openApiSchema(acceptInviteSchema) })
  @ApiNoContentResponse({
    description: '계정 활성화. 로그인은 따로 (/auth/login)',
  })
  @ApiErrors({
    400: 'VALIDATION_FAILED · TOKEN_INVALID (무효·만료·사용된 링크)',
    429: 'RATE_LIMITED (reason: RATE_LIMIT)',
  })
  async acceptInvite(
    @Body(new ZodBody(acceptInviteSchema))
    body: z.infer<typeof acceptInviteSchema>,
    @Req() req: Request,
  ): Promise<void> {
    await this.auth.acceptInvite(body, clientIp(req));
  }

  // 변경은 신뢰 기기 쿠키를 쓰므로 CSRF 헤더가 필요하다. 요청도 같은 경로라 함께 검사 (docs/api.md 0장 인증)
  @Post('auth/password-reset')
  @RequireCsrfHeader()
  @ApiBody({ schema: openApiSchema(passwordResetSchema) })
  @ApiAcceptedResponse({
    description:
      '{ email }: 재설정 메일 요청. 계정이 있든 없든 같은 응답 (메일은 ACTIVE 계정에만, 이메일당 1시간 3번)',
  })
  @ApiNoContentResponse({
    description:
      '{ token, password }: 비밀번호 변경. 로그인 토큰 전부 폐기, 이 브라우저에 신뢰 기기 쿠키 새로 발급. 로그인은 따로 (/auth/login)',
  })
  @ApiErrors({
    400: 'VALIDATION_FAILED · TOKEN_INVALID (무효·만료·사용된 링크)',
    429: 'RATE_LIMITED (reason: RATE_LIMIT)',
  })
  async passwordReset(
    @Body(new ZodBody(passwordResetSchema))
    body: z.infer<typeof passwordResetSchema>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    if ('email' in body) {
      await this.auth.requestPasswordReset(body.email, clientIp(req));
      res.status(202);
      return;
    }
    setDeviceCookie(res, await this.auth.resetPassword(body, clientIp(req)));
    res.status(204);
  }

  @Get('me')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOkResponse({ schema: openApiSchema(meResponseSchema, 'output') })
  @ApiErrors({ 401: 'LOGIN_REQUIRED · UNAUTHORIZED' })
  me(@CurrentUser() user: AuthUser) {
    return this.auth.me(user.id);
  }

  // Authorization으로 인증하고 쿠키를 쓰지 않아 CSRF 헤더 검사 대상이 아니다 (docs/api.md 0장 인증)
  @Patch('me')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiBody({ schema: openApiSchema(updateMeSchema) })
  @ApiOkResponse({ schema: openApiSchema(meResponseSchema, 'output') })
  @ApiErrors({
    400: 'VALIDATION_FAILED',
    401: 'LOGIN_REQUIRED · UNAUTHORIZED',
  })
  updateMe(
    @CurrentUser() user: AuthUser,
    @Body(new ZodBody(updateMeSchema)) body: z.infer<typeof updateMeSchema>,
  ) {
    return this.auth.updateMe(user, body);
  }

  // Authorization으로 인증하고 쿠키는 지우기만 해 CSRF 헤더 검사 대상이 아니다 (docs/api.md 0장 인증)
  @Delete('me')
  @HttpCode(204)
  @RequireRoles('CUSTOMER')
  @ApiBearerAuth()
  @ApiBody({ schema: openApiSchema(withdrawSchema) })
  @ApiNoContentResponse({
    description:
      '탈퇴. 개인정보 익명화, 주문되지 않은 견적의 글·파일 정리, 토큰 전부 폐기, refresh 쿠키 삭제. 주문 기록은 유지',
  })
  @ApiErrors({
    400: 'VALIDATION_FAILED',
    401: 'LOGIN_REQUIRED · UNAUTHORIZED · INVALID_CREDENTIALS (로그인 실패로 셈)',
    403: 'FORBIDDEN (고객만)',
    409: 'ACCOUNT_HAS_ACTIVE_ITEMS (details.reason: ORDER_IN_PROGRESS · REFUND_PENDING · QUOTE_IN_REVIEW)',
    429: 'RATE_LIMITED (로그인 실패 제한)',
  })
  async withdraw(
    @CurrentUser() user: AuthUser,
    @Body(new ZodBody(withdrawSchema)) body: z.infer<typeof withdrawSchema>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.withdrawal.withdraw(user, body.password, clientIp(req));
    res.clearCookie(REFRESH_COOKIE, refreshCookie);
  }

  private sendSession(
    res: Response,
    result: SessionResult & { device: Cookie },
  ) {
    res.cookie(
      refreshCookieName(audienceOfRole(result.user.role)),
      result.refreshToken,
      refreshCookieOptions(result.rememberMe),
    );
    setDeviceCookie(res, result.device);
    return {
      accessToken: result.accessToken,
      expiresIn: result.expiresIn,
      user: result.user,
    };
  }
}

function setDeviceCookie(res: Response, device: Cookie): void {
  res.cookie(device.name, device.value, {
    ...baseCookie,
    path: REFRESH_COOKIE_PATH, // 로그인 요청에만 실려 오면 됨
    maxAge: TRUSTED_DEVICE_TTL_SECONDS * 1000,
  });
}

/**
 * 요청자 IP. 프록시 뒤에서는 `app.set('trust proxy', …)`가 있어야 실제 IP가 된다(인프라 설정).
 */
function clientIp(req: Request): string {
  return req.ip ?? 'unknown';
}

/** Cookie 헤더를 읽는다 (cookie-parser 없이) */
function readCookies(req: Request): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const name = part.slice(0, eq).trim();
    try {
      out[name] = decodeURIComponent(part.slice(eq + 1).trim());
    } catch {
      // 잘못 인코딩된 쿠키는 무시
    }
  }
  return out;
}
