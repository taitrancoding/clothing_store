import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Prisma } from '../../generated/prisma';
import { PrismaService } from '../../prisma/prisma.service';
import { Actor } from './identity/actor';
import { UsersService } from './users.service';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';
const ADDRESS_ID = '33333333-3333-4333-8333-333333333333';

const publicUser = {
  id: USER_ID,
  email: 'user@example.com',
  fullName: 'Test User',
  phone: '0901234567',
  status: 'ACTIVE',
  roles: ['USER'],
  emailVerifiedAt: new Date('2026-01-01'),
  createdAt: new Date('2026-01-01'),
  updatedAt: new Date('2026-01-01'),
};

const address = {
  id: ADDRESS_ID,
  userId: USER_ID,
  receiverName: 'Test User',
  phone: '0901234567',
  line1: '123 Le Loi',
  ward: 'Ben Nghe',
  district: '1',
  province: 'HCM',
  postalCode: '700000',
  isDefault: true,
};

function actor(overrides: Partial<Actor> = {}): Actor {
  return {
    id: USER_ID,
    roles: ['USER'],
    ...overrides,
  };
}

describe('UsersService', () => {
  let service: UsersService;
  let prisma: {
    user: Record<string, jest.Mock>;
    address: Record<string, jest.Mock>;
    $transaction: jest.Mock;
    $executeRaw: jest.Mock;
  };

  beforeEach(async () => {
    prisma = {
      user: {
        findUnique: jest.fn(),
        findMany: jest.fn(),
        count: jest.fn(),
        update: jest.fn(),
      },
      address: {
        findUnique: jest.fn(),
        findMany: jest.fn(),
        findFirst: jest.fn(),
        count: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
        delete: jest.fn(),
      },
      $executeRaw: jest.fn().mockResolvedValue(0),
      $transaction: jest.fn(),
    };

    prisma.$transaction.mockImplementation(
      async (work: (tx: unknown) => unknown) =>
        work({
          ...prisma,
          $executeRaw: prisma.$executeRaw,
        }),
    );

    const module: TestingModule = await Test.createTestingModule({
      providers: [UsersService, { provide: PrismaService, useValue: prisma }],
    }).compile();

    service = module.get(UsersService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('safe retrieval', () => {
    it('findById uses public select and omits credentials', async () => {
      prisma.user.findUnique.mockResolvedValue(publicUser);

      const result = await service.findById(USER_ID);

      expect(result).toEqual(publicUser);
      expect(result).not.toHaveProperty('password');
      expect(result).not.toHaveProperty('passwordHash');
      expect(prisma.user.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: USER_ID },
          select: expect.not.objectContaining({
            password: true,
            passwordHash: true,
          }),
        }),
      );
    });

    it('findById throws NotFoundException when missing', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      await expect(service.findById(USER_ID)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('findByEmail returns a public user or null', async () => {
      prisma.user.findUnique.mockResolvedValue(publicUser);
      await expect(service.findByEmail('user@example.com')).resolves.toEqual(
        publicUser,
      );

      prisma.user.findUnique.mockResolvedValue(null);
      await expect(
        service.findByEmail('missing@example.com'),
      ).resolves.toBeNull();
    });
  });

  describe('authorization', () => {
    it('allows a user to read their own profile', async () => {
      prisma.user.findUnique.mockResolvedValue(publicUser);
      await expect(service.getProfile(actor(), USER_ID)).resolves.toEqual(
        publicUser,
      );
    });

    it('forbids a user from reading another profile', async () => {
      await expect(
        service.getProfile(actor(), OTHER_ID),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
    });

    it('allows staff to read another profile', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...publicUser, id: OTHER_ID });
      await expect(
        service.getProfile(actor({ roles: ['ADMIN'] }), OTHER_ID),
      ).resolves.toMatchObject({ id: OTHER_ID });
    });

    it('forbids non-staff from listing users', async () => {
      await expect(
        service.listUsers(actor(), { page: 1, limit: 20 } as any),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('forbids non-staff from updating status', async () => {
      await expect(
        service.updateStatus(actor(), USER_ID, 'SUSPENDED' as any),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('pagination', () => {
    it('returns items and meta for staff listing', async () => {
      prisma.user.findMany.mockResolvedValue([publicUser]);
      prisma.user.count.mockResolvedValue(21);

      const result = await service.listUsers(actor({ roles: ['MANAGER'] }), {
        page: 2,
        limit: 10,
        search: 'test',
        status: 'ACTIVE',
        role: 'USER',
        sortBy: 'email',
        sortOrder: 'asc',
      } as any);

      expect(result.meta).toEqual({
        page: 2,
        limit: 10,
        total: 21,
        totalPages: 3,
      });
      expect(prisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          skip: 10,
          take: 10,
          orderBy: { email: 'asc' },
        }),
      );
    });
  });

  describe('profile updates', () => {
    it('rejects empty updates', async () => {
      await expect(
        service.updateProfile(actor(), USER_ID, {}),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('maps unique conflicts to ConflictException', async () => {
      prisma.user.findUnique.mockResolvedValue(publicUser);
      prisma.user.update.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('dup', {
          code: 'P2002',
          clientVersion: '7.10.0',
          meta: { target: ['email'] },
        }),
      );

      await expect(
        service.updateProfile(actor(), USER_ID, { email: 'taken@example.com' }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('updates allowed fields only', async () => {
      prisma.user.findUnique.mockResolvedValue(publicUser);
      prisma.user.update.mockResolvedValue({ ...publicUser, fullName: 'New' });

      await service.updateProfile(actor(), USER_ID, { fullName: 'New' });

      expect(prisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { fullName: 'New' },
          select: expect.not.objectContaining({ password: true }),
        }),
      );
    });
  });

  describe('addresses', () => {
    it("hides another user's address as not found", async () => {
      prisma.address.findUnique.mockResolvedValue({
        ...address,
        userId: OTHER_ID,
      });

      await expect(
        service.getAddress(actor(), USER_ID, ADDRESS_ID),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('creates the first address as default', async () => {
      prisma.user.findUnique.mockResolvedValue(publicUser);
      prisma.address.count.mockResolvedValue(0);
      prisma.address.create.mockResolvedValue(address);

      const created = await service.createAddress(actor(), USER_ID, {
        receiverName: 'Test User',
        phone: '0901234567',
        line1: '123 Le Loi',
      });

      expect(created.isDefault).toBe(true);
      expect(prisma.address.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ isDefault: true, userId: USER_ID }),
        }),
      );
    });

    it('clears previous defaults when setting a default address', async () => {
      prisma.address.findUnique.mockResolvedValue({
        ...address,
        isDefault: false,
      });
      prisma.address.update.mockResolvedValue({ ...address, isDefault: true });

      await service.setDefaultAddress(actor(), USER_ID, ADDRESS_ID);

      expect(prisma.address.updateMany).toHaveBeenCalledWith({
        where: { userId: USER_ID, isDefault: true },
        data: { isDefault: false },
      });
      expect(prisma.$transaction).toHaveBeenCalled();
      expect(prisma.$executeRaw).toHaveBeenCalled();
    });

    it('promotes another address when deleting the default', async () => {
      const nextId = '44444444-4444-4444-8444-444444444444';
      prisma.address.findUnique.mockResolvedValue(address);
      prisma.address.delete.mockResolvedValue(address);
      prisma.address.findFirst.mockResolvedValue({ id: nextId });

      await service.deleteAddress(actor(), USER_ID, ADDRESS_ID);

      expect(prisma.address.update).toHaveBeenCalledWith({
        where: { id: nextId },
        data: { isDefault: true },
      });
    });

    it('rejects clearing default without choosing another address', async () => {
      prisma.address.findUnique.mockResolvedValue(address);

      await expect(
        service.updateAddress(actor(), USER_ID, ADDRESS_ID, {
          isDefault: false,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('maps missing records during update to NotFoundException', async () => {
      prisma.user.findUnique.mockResolvedValue(publicUser);
      prisma.user.update.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('missing', {
          code: 'P2025',
          clientVersion: '7.10.0',
        }),
      );

      await expect(
        service.updateProfile(actor(), USER_ID, { fullName: 'New' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
