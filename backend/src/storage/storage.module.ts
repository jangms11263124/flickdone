import { Module } from '@nestjs/common';
import { ObjectStorage, S3ObjectStorage } from './object-storage';

@Module({
  providers: [{ provide: ObjectStorage, useClass: S3ObjectStorage }],
  exports: [ObjectStorage],
})
export class StorageModule {}
