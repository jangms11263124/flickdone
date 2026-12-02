import { Module } from '@nestjs/common';
import { AiIntakeModule } from '../ai/ai-intake.module';
import { AuthModule } from '../auth/auth.module';
import { StorageModule } from '../storage/storage.module';
import { QuotesModule } from '../quotes/quotes.module';
import { ExhibitEstimateService } from './exhibit-estimate.service';
import {
  AdminExhibitsController,
  PublicExhibitsController,
} from './exhibits.controller';
import { ExhibitsService } from './exhibits.service';

@Module({
  imports: [AuthModule, StorageModule, AiIntakeModule, QuotesModule],
  controllers: [PublicExhibitsController, AdminExhibitsController],
  providers: [ExhibitsService, ExhibitEstimateService],
})
export class ExhibitsModule {}
