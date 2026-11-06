import { Inject, Injectable } from '@nestjs/common';
import type { z } from 'zod';
import { lockActor, type AuthUser } from '../auth/auth.guard';
import {
  issueServiceToken,
  listServiceClients,
  revokeServiceToken,
} from '../auth/service-clients';
import { ApiError } from '../common/api-error';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import type { issueServiceClientSchema } from './service-clients.schema';

type Client = Awaited<ReturnType<typeof listServiceClients>>[number];
const view = ({ publicId, name, scopes, revokedAt }: Client) => ({
  clientId: publicId,
  name,
  scopes,
  revokedAt: revokedAt?.toISOString() ?? null,
});

/** 외부 시스템 토큰 관리 (api.md 8장, ADMIN). 쓰기는 요청자 users 행을 공유 잠금한다 (ERD 5장 잠금) */
@Injectable()
export class ServiceClientsService {
  constructor(@Inject(DRIZZLE) private readonly db: Db) {}

  issue(actor: AuthUser, input: z.infer<typeof issueServiceClientSchema>) {
    return this.db.transaction(async (tx) => {
      await lockActor(tx, actor);
      const { token, ...client } = await issueServiceToken(
        tx,
        input.name,
        input.scopes,
      );
      return { ...view(client), token };
    });
  }

  async list() {
    return { items: (await listServiceClients(this.db)).map(view) };
  }

  revoke(actor: AuthUser, clientId: string) {
    return this.db.transaction(async (tx) => {
      await lockActor(tx, actor);
      const client = await revokeServiceToken(tx, clientId);
      if (!client)
        throw new ApiError(404, 'NOT_FOUND', '외부 시스템을 찾을 수 없습니다');
      return view(client);
    });
  }
}
