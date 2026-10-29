import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { QuotesModule } from '../quotes/quotes.module';
import { ReviewTasksController } from './review-tasks.controller';
import { ReviewTaskService } from './review-task.service';

@Module({
  imports: [AuthModule, QuotesModule],
  controllers: [ReviewTasksController],
  providers: [ReviewTaskService],
})
export class ReviewModule {}
