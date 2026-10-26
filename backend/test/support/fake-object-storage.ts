import { ObjectStorage } from '../../src/storage/object-storage';

type StoredObject = { sizeBytes: number; contentType: string | null };
type Operation = 'presignPut' | 'presignGet' | 'head' | 'copy' | 'delete';
type GetOptions = { contentType: string; fileName: string };

/**
 * 메모리 저장소. 브라우저 PUT은 `put`으로 흉내 내고, 저장소 장애·이상 동작은 필드로 일부러 만든다.
 * 서명 검증·시간 제한은 S3ObjectStorage 단위·실제 MinIO 테스트가 맡는다
 */
export class FakeObjectStorage extends ObjectStorage {
  readonly configured = true;
  readonly objects = new Map<string, StoredObject>();
  readonly calls: { op: Operation; key: string; options?: GetOptions }[] = [];
  /** 이 동작을 부르면 던질 오류 */
  readonly failures: Partial<Record<Operation, Error>> = {};
  /** 복사본 크기를 원본과 다르게 만든다 */
  copySizeDelta = 0;
  /** 복사 직전에 원본이 사라진 것처럼 */
  vanishBeforeCopy = false;

  put(key: string, sizeBytes: number, contentType: string | null) {
    this.objects.set(key, { sizeBytes, contentType });
  }

  reset() {
    this.objects.clear();
    this.calls.length = 0;
    for (const op of Object.keys(this.failures) as Operation[])
      delete this.failures[op];
    this.copySizeDelta = 0;
    this.vanishBeforeCopy = false;
  }

  presignPut(key: string): Promise<string> {
    return this.run('presignPut', key, () => `https://storage.test/${key}?put`);
  }

  presignGet(key: string, options: GetOptions): Promise<string> {
    return this.run(
      'presignGet',
      key,
      () => `https://storage.test/${key}?get`,
      options,
    );
  }

  head(key: string): Promise<StoredObject | null> {
    return this.run('head', key, () => this.objects.get(key) ?? null);
  }

  copy(from: string, to: string): Promise<boolean> {
    return this.run('copy', from, () => {
      if (this.vanishBeforeCopy) this.objects.delete(from);
      const source = this.objects.get(from);
      if (!source) return false;
      this.objects.set(to, {
        ...source,
        sizeBytes: source.sizeBytes + this.copySizeDelta,
      });
      return true;
    });
  }

  delete(key: string): Promise<void> {
    return this.run('delete', key, () => {
      this.objects.delete(key);
    });
  }

  ping(): Promise<void> {
    return Promise.resolve();
  }

  private run<T>(
    op: Operation,
    key: string,
    act: () => T,
    options?: GetOptions,
  ): Promise<T> {
    this.calls.push(options ? { op, key, options } : { op, key });
    const failure = this.failures[op];
    return failure ? Promise.reject(failure) : Promise.resolve(act());
  }
}
