import { Module } from '@nestjs/common';
import { AiIntakeModule } from '../ai/ai-intake.module';
import { AuthModule } from '../auth/auth.module';
import { HistoryEmbeddingJob } from './history-embedding';
import { QuoteAccess } from './quote-access';
import { QuoteExpiry } from './quote-expiry';
import {
  createShapeEmbeddingProvider,
  QuoteRagService,
  ShapeEmbeddingProvider,
} from './quote-rag.service';
import { QuoteService } from './quote.service';
import { QuotesController } from './quotes.controller';

@Module({
  imports: [AiIntakeModule, AuthModule],
  controllers: [QuotesController],
  providers: [
    QuoteAccess,
    QuoteService,
    QuoteRagService,
    QuoteExpiry,
    HistoryEmbeddingJob,
    {
      provide: ShapeEmbeddingProvider,
      useFactory: createShapeEmbeddingProvider,
    },
  ],
  exports: [QuoteService, QuoteRagService],
})
export class QuotesModule {}
