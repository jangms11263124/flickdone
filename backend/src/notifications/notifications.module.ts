import { Module } from '@nestjs/common';
import { MailModule } from '../mail/mail.module';
import { NotificationSender } from './notification-sender';

@Module({
  imports: [MailModule],
  providers: [NotificationSender],
})
export class NotificationsModule {}
