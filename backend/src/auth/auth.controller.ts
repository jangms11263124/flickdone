import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { CookieOptions, Request, Response } from 'express';
import { z } from 'zod';
import { ZodBody } from '../common/validation';
import { normalizeEmail } from './auth-crypto';
import {
  PASSWORD_MAX,
  PASSWORD_MIN,
  REFRESH_COOKIE,
  REFRESH_COOKIE_PATH,
  REFRESH_TOKEN_TTL_SECONDS,
  TRUSTED_DEVICE_TTL_SECONDS,
} from './auth.constants';
import { AuthGuard, CurrentUser, type AuthUser } from './auth.guard';
import { AuthService, type Cookie, type SessionResult } from './auth.service';

const email = z.string().transform(normalizeEmail).pipe(z.email().max(255));
const signupSchema = z.object({
  email,
  password: z.string().min(PASSWORD_MIN).max(PASSWORD_MAX),
  name: z.string().trim().min(1).max(100).optional(),
  companyName: z.string().trim().min(1).max(100).optional(),
  phone: z.string().trim().min(1).max(30).optional(),
});
const loginSchema = z.object({
  email,
  password: z.string().min(1).max(PASSWORD_MAX),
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

/** 가입·로그인·토큰 갱신·로그아웃·내 정보 (docs/api.md 2장) */
@Controller()
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('auth/signup')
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
  async login(
    @Body(new ZodBody(loginSchema)) body: z.infer<typeof loginSchema>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.login(body, clientIp(req), readCookies(req));
    return this.sendSession(res, result);
  }

  @Post('auth/refresh')
  @HttpCode(200)
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.refresh(readCookies(req)[REFRESH_COOKIE]);
    res.cookie(REFRESH_COOKIE, result.refreshToken, {
      ...refreshCookie,
      maxAge: REFRESH_TOKEN_TTL_SECONDS * 1000,
    });
    return { accessToken: result.accessToken, expiresIn: result.expiresIn };
  }

  @Post('auth/logout')
  @HttpCode(204)
  async logout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.auth.logout(readCookies(req)[REFRESH_COOKIE]);
    res.clearCookie(REFRESH_COOKIE, refreshCookie);
  }

  @Get('me')
  @UseGuards(AuthGuard)
  me(@CurrentUser() user: AuthUser) {
    return this.auth.me(user.id);
  }

  private sendSession(
    res: Response,
    result: SessionResult & { device: Cookie },
  ) {
    res.cookie(REFRESH_COOKIE, result.refreshToken, {
      ...refreshCookie,
      maxAge: REFRESH_TOKEN_TTL_SECONDS * 1000,
    });
    res.cookie(result.device.name, result.device.value, {
      ...baseCookie,
      path: REFRESH_COOKIE_PATH, // 로그인 요청에만 실려 오면 됨
      maxAge: TRUSTED_DEVICE_TTL_SECONDS * 1000,
    });
    return {
      accessToken: result.accessToken,
      expiresIn: result.expiresIn,
      user: result.user,
    };
  }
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
