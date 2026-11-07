import type { ConfigService } from '@nestjs/config';
import type { Env } from '../../src/config/env';
import type { Db } from '../../src/db/drizzle.module';
import type * as s from '../../src/db/schema';
import type { Mailer } from '../../src/mail/mailer';
import { NotificationSender } from '../../src/notifications/notification-sender';

/** 알림 행을 발송기와 같은 방식으로 메일로 만든다. 메일은 보내지 않는다 */
export function renderMail(db: Db, row: typeof s.notifications.$inferSelect) {
  const config = {
    get: () => 'http://localhost:3001', // render는 APP_ORIGIN만 읽는다
  } as unknown as ConfigService<Env, true>;
  return new NotificationSender(db, {} as Mailer, config).render(row);
}

/** 업무 코드가 만든 알림 행을 발송기가 실제로 메일로 만들 수 있는지 (Jira 131) */
export async function expectMailable(
  db: Db,
  rows: (typeof s.notifications.$inferSelect)[],
) {
  for (const row of rows) {
    const mail = await renderMail(db, row);
    expect(mail?.subject).toMatch(/^\[flickdone\] .+ \((ORD|Q)-/);
  }
}
