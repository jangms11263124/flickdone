import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createTransport, type Transporter } from 'nodemailer';
import { LOOPBACK_HOSTS, type Env } from '../config/env';

export type MailAttachment = {
  filename: string;
  content: Buffer;
  contentType: string;
};
export type Mail = {
  to: string;
  subject: string;
  text: string;
  attachments?: MailAttachment[]; // 견적서·주문서 PDF (S15P31D110-362)
};

/**
 * 오류의 코드만 남긴다. 오류 문장에는 받는 주소가 섞일 수 있어 저장·로그하지 않는다.
 * nodemailer는 code·responseCode, DB 오류는 drizzle이 감싸므로 cause의 pg 코드를 본다
 */
export function errorCode(error: unknown, fallback = 'SEND_FAILED'): string {
  const { code, responseCode, cause } = (error ?? {}) as {
    code?: unknown;
    responseCode?: unknown;
    cause?: unknown;
  };
  if (typeof code !== 'string')
    return cause ? errorCode(cause, fallback) : fallback;
  return typeof responseCode === 'number' ? `${code} ${responseCode}` : code;
}

/**
 * 루프백이 아니면 TLS를 강제한다. smtp://는 서버가 STARTTLS를 지원하지 않거나 중간에서 막히면
 * 평문으로 보내므로 초대 링크(토큰)·SMTP 계정이 드러날 수 있다. smtps://는 처음부터 TLS
 */
export function requiresTls(url: string): boolean {
  return !LOOPBACK_HOSTS.has(new URL(url).hostname);
}

/** 메일 발송 (docs/api.md 8장 알림, docs/erd.md 5.3). 테스트는 이 클래스를 가짜로 바꿔 보낸 메일을 본다 */
export abstract class Mailer {
  abstract send(mail: Mail): Promise<void>;
}

@Injectable()
export class SmtpMailer extends Mailer {
  private readonly logger = new Logger(SmtpMailer.name);
  private readonly transport: Transporter | null;
  private readonly from: string;

  constructor(config: ConfigService<Env, true>) {
    super();
    const url = config.get('SMTP_URL', { infer: true });
    // 기본 시간 제한(연결 2분·무응답 10분)이면 SMTP가 막혔을 때 초대 요청이 그만큼 멈춘다
    this.transport = url
      ? createTransport({
          url,
          requireTLS: requiresTls(url),
          connectionTimeout: 10_000,
          greetingTimeout: 10_000,
          socketTimeout: 20_000,
        })
      : null;
    this.from = config.get('MAIL_FROM', { infer: true });
  }

  async send(mail: Mail): Promise<void> {
    if (!this.transport) {
      // 링크에 토큰이 들어 있으므로 본문·수신자는 로그에 남기지 않는다
      this.logger.warn(`SMTP_URL이 없어 메일을 보내지 않음: ${mail.subject}`);
      return;
    }
    await this.transport.sendMail({ from: this.from, ...mail });
  }
}
