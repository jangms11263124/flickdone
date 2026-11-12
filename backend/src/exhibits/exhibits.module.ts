import { Module } from '@nestjs/common';
import { AiIntakeModule } from '../ai/ai-intake.module';
import { AuthModule } from '../auth/auth.module';
import { StorageModule } from '../storage/storage.module';
import {
  AdminExhibitsController,
  PublicExhibitsController,
} from './exhibits.controller';
import { ExhibitsService } from './exhibits.service';

@Module({
  imports: [AuthModule, StorageModule, AiIntakeModule],
  controllers: [PublicExhibitsController, AdminExhibitsController],
  providers: [ExhibitsService],
})
export class ExhibitsModule {}
