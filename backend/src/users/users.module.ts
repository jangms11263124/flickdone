import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { MailModule } from '../mail/mail.module';
import { AdminUsersController } from './admin-users.controller';
import { AdminUsersService } from './admin-users.service';
import { ServiceClientsController } from './service-clients.controller';
import { ServiceClientsService } from './service-clients.service';

@Module({
  imports: [AuthModule, MailModule],
  controllers: [AdminUsersController, ServiceClientsController],
  providers: [AdminUsersService, ServiceClientsService],
})
export class UsersModule {}
