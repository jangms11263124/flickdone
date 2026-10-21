import type { users } from '../../src/db/schema';

type AccountChange =
  'DISABLED' | 'INVITED' | 'DELETED' | 'TOKEN_CHANGED' | 'ROLE_CHANGED';

/** 인증 재검증 테스트에서 변경할 계정 속성만 만든다. */
export function accountChangePatch(
  change: AccountChange,
  changedRole: typeof users.$inferSelect.role,
): Partial<typeof users.$inferInsert> {
  switch (change) {
    case 'DELETED':
      return { deletedAt: new Date() };
    case 'TOKEN_CHANGED':
      return { tokenVersion: 1 };
    case 'ROLE_CHANGED':
      return { role: changedRole };
    default:
      return { status: change };
  }
}
