import { UserRole } from '../../../generated/prisma';

export type Actor = {
  id: string;
  roles: UserRole[];
};

export const STAFF_ROLES: readonly UserRole[] = [
  UserRole.ADMIN,
  UserRole.MANAGER,
];

export function isStaff(actor: Actor): boolean {
  return actor.roles.some((role) => STAFF_ROLES.includes(role));
}
