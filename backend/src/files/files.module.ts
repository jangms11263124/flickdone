import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { StorageModule } from '../storage/storage.module';
import { FileActors } from './file-actor';
import { FilesController } from './files.controller';
import { FilesService } from './files.service';
import { UploadCleanup } from './upload-cleanup';

@Module({
  imports: [AuthModule, StorageModule],
  controllers: [FilesController],
  providers: [FileActors, FilesService, UploadCleanup],
})
export class FilesModule {}
