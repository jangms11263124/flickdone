import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ReviewTasksController } from './review-tasks.controller';
import { ReviewTaskService } from './review-task.service';

@Module({
  imports: [AuthModule],
  controllers: [ReviewTasksController],
  providers: [ReviewTaskService],
})
export class ReviewModule {}
