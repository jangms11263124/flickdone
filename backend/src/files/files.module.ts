import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { StorageModule } from '../storage/storage.module';
import { AdminFilesController } from './admin-files.controller';
import { FileActors } from './file-actor';
import { FileAnalysisService } from './file-analysis.service';
import { FilesController } from './files.controller';
import { FilesService } from './files.service';
import { UploadCleanup } from './upload-cleanup';

@Module({
  imports: [AuthModule, StorageModule],
  controllers: [FilesController, AdminFilesController],
  providers: [FileActors, FilesService, FileAnalysisService, UploadCleanup],
})
export class FilesModule {}
