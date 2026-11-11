import { Module } from '@nestjs/common';
import { MailModule } from '../mail/mail.module';
import { NotificationDocumentCleanup } from './notification-document-cleanup';
import { NotificationSender } from './notification-sender';

@Module({
  imports: [MailModule],
  providers: [NotificationSender, NotificationDocumentCleanup],
})
export class NotificationsModule {}
