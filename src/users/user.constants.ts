import { Prisma } from '../../generated/prisma';

/** Explicit projection: never select the credential column. */
export const USER_PUBLIC_SELECT = {
  id: true,
  email: true,
  fullName: true,
  phone: true,
  status: true,
  roles: true,
  emailVerifiedAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.UserSelect;

export const ADDRESS_SELECT = {
  id: true,
  userId: true,
  receiverName: true,
  phone: true,
  line1: true,
  ward: true,
  district: true,
  province: true,
  postalCode: true,
  isDefault: true,
} satisfies Prisma.AddressSelect;

export const USER_SORT_FIELDS = [
  'createdAt',
  'updatedAt',
  'email',
  'fullName',
  'status',
] as const;

export type UserSortField = (typeof USER_SORT_FIELDS)[number];
