import {
  ObjectStorage,
  type ObjectPage,
} from '../../src/storage/object-storage';

type StoredObject = {
  sizeBytes: number;
  contentType: string | null;
  bytes?: Buffer;
  /** 고아 정리 시험은 이 값을 과거로 바꿔 오래된 객체를 만든다 */
  modifiedAt: Date;
};
type Operation =
  | 'presignPut'
  | 'presignGet'
  | 'head'
  | 'copy'
  | 'read'
  | 'write'
  | 'delete'
  | 'list';
/** S3 ListObjectsV2 한 쪽 최대 개수 */
const LIST_PAGE = 1000;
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
  /** 주면 copy가 이 함수가 돌려준 약속이 풀릴 때까지 멈춘다(복사 중에 다른 요청을 끼우는 동시성 시험) */
  copyGate: (() => Promise<void>) | null = null;

  /** bytes를 주면 `read`가 그 내용을 돌려준다(사양서 시험). 없으면 크기만 흉내 낸다 */
  put(
    key: string,
    sizeBytes: number,
    contentType: string | null,
    bytes?: Buffer,
  ) {
    this.objects.set(key, {
      sizeBytes,
      contentType,
      ...(bytes ? { bytes } : {}),
      modifiedAt: new Date(),
    });
  }

  reset() {
    this.objects.clear();
    this.calls.length = 0;
    for (const op of Object.keys(this.failures) as Operation[])
      delete this.failures[op];
    this.copySizeDelta = 0;
    this.vanishBeforeCopy = false;
    this.copyGate = null;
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

  head(
    key: string,
  ): Promise<{ sizeBytes: number; contentType: string | null } | null> {
    return this.run('head', key, () => {
      const object = this.objects.get(key);
      return object
        ? { sizeBytes: object.sizeBytes, contentType: object.contentType }
        : null;
    });
  }

  read(key: string, maxBytes: number): Promise<Buffer | null> {
    return this.run('read', key, () => {
      const object = this.objects.get(key);
      if (!object) return null;
      const bytes = object.bytes ?? Buffer.alloc(object.sizeBytes);
      if (bytes.length > maxBytes) throw new Error('OBJECT_TOO_LARGE');
      return bytes;
    });
  }

  async copy(from: string, to: string): Promise<boolean> {
    if (this.copyGate) await this.copyGate();
    return this.run('copy', from, () => {
      if (this.vanishBeforeCopy) this.objects.delete(from);
      const source = this.objects.get(from);
      if (!source) return false;
      this.objects.set(to, {
        ...source,
        sizeBytes: source.sizeBytes + this.copySizeDelta,
        modifiedAt: new Date(),
      });
      return true;
    });
  }

  write(key: string, body: Buffer, contentType: string): Promise<void> {
    return this.run('write', key, () => {
      this.put(key, body.length, contentType, body);
    });
  }

  delete(key: string): Promise<void> {
    return this.run('delete', key, () => {
      this.objects.delete(key);
    });
  }

  /** next는 앞 쪽의 마지막 키 (실제 S3는 불투명한 토큰) */
  list(prefix: string, next: string | null): Promise<ObjectPage> {
    return this.run('list', prefix, () => {
      const keys = [...this.objects.keys()]
        .filter(
          (key) => key.startsWith(prefix) && (next === null || key > next),
        )
        .sort((a, b) => (a < b ? -1 : 1));
      const page = keys.slice(0, LIST_PAGE);
      return {
        objects: page.map((key) => ({
          key,
          modifiedAt: this.objects.get(key)!.modifiedAt,
        })),
        next: keys.length > LIST_PAGE ? (page.at(-1) ?? null) : null,
      };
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
