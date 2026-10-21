import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import {
  AdminPolicyController,
  PublicPolicyController,
} from './policy.controller';
import { PolicyService } from './policy.service';

@Module({
  imports: [AuthModule],
  controllers: [PublicPolicyController, AdminPolicyController],
  providers: [PolicyService],
  exports: [PolicyService],
})
export class PolicyModule {}
