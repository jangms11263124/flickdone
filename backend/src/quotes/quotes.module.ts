import { Module } from '@nestjs/common';
import { AiIntakeModule } from '../ai/ai-intake.module';
import { AuthModule } from '../auth/auth.module';
import { QuoteAccess } from './quote-access';
import { QuoteExpiry } from './quote-expiry';
import {
  QuoteRagService,
  ShapeEmbeddingProvider,
  UnavailableShapeEmbeddingProvider,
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
    {
      provide: ShapeEmbeddingProvider,
      useClass: UnavailableShapeEmbeddingProvider,
    },
  ],
  exports: [QuoteService, QuoteRagService],
})
export class QuotesModule {}
