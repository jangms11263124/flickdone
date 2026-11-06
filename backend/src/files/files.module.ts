import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PubSubModule } from '../pubsub/pubsub.module';
import { QuotesModule } from '../quotes/quotes.module';
import { StorageModule } from '../storage/storage.module';
import { AdminFilesController } from './admin-files.controller';
import { AnalysisPostProcessor } from './analysis-post-processor';
import { AnalysisPublisher } from './analysis-publisher';
import { AnalysisWatcher } from './analysis-watcher';
import { FileActors } from './file-actor';
import { FileAnalysisService } from './file-analysis.service';
import { FilePurge } from './file-purge';
import { FilesController } from './files.controller';
import { FilesService } from './files.service';
import { OrphanObjectCleanup } from './orphan-object-cleanup';
import { UploadCleanup } from './upload-cleanup';

@Module({
  // QuotesModule: 완료 후처리가 임베딩 규칙(QuoteRagService)을 같이 쓴다
  imports: [AuthModule, StorageModule, PubSubModule, QuotesModule],
  controllers: [FilesController, AdminFilesController],
  providers: [
    FileActors,
    FilesService,
    FileAnalysisService,
    UploadCleanup,
    FilePurge,
    OrphanObjectCleanup,
    AnalysisPublisher,
    AnalysisWatcher,
    AnalysisPostProcessor,
  ],
})
export class FilesModule {}
