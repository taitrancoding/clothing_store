import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { Prisma, UserStatus } from '../../generated/prisma';
import { CreateAddressDto } from './dto/create-address.dto';
import { QueryUsersDto } from './dto/query-users.dto';
import { UpdateAddressDto } from './dto/update-address.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { Actor, isStaff } from './identity/actor';
import { ADDRESS_SELECT, USER_PUBLIC_SELECT } from './user.constants';

type TxClient = Prisma.TransactionClient;

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: USER_PUBLIC_SELECT,
    });
    if (!user) {
      throw new NotFoundException(`User with ID ${id} not found`);
    }
    return user;
  }

  async findByEmail(email: string) {
    return this.prisma.user.findUnique({
      where: { email },
      select: USER_PUBLIC_SELECT,
    });
  }

  async getProfile(actor: Actor, userId: string) {
    this.assertCanAccessUser(actor, userId);
    return this.findById(userId);
  }

  async listUsers(actor: Actor, query: QueryUsersDto) {
    this.assertStaff(actor);

    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const sortBy = query.sortBy ?? 'createdAt';
    const sortOrder = query.sortOrder ?? 'desc';

    const where: Prisma.UserWhereInput = {};
    if (query.status) {
      where.status = query.status;
    }
    if (query.role) {
      where.roles = { has: query.role };
    }
    if (query.search?.trim()) {
      const search = query.search.trim();
      where.OR = [
        { email: { contains: search, mode: 'insensitive' } },
        { fullName: { contains: search, mode: 'insensitive' } },
        { phone: { contains: search } },
      ];
    }

    const [items, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        select: USER_PUBLIC_SELECT,
        orderBy: { [sortBy]: sortOrder },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.user.count({ where }),
    ]);

    return {
      items,
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 0,
      },
    };
  }

  async updateProfile(actor: Actor, userId: string, dto: UpdateProfileDto) {
    this.assertCanAccessUser(actor, userId);
    const data = this.toProfileUpdateData(dto);
    await this.findById(userId);

    try {
      return await this.prisma.user.update({
        where: { id: userId },
        data,
        select: USER_PUBLIC_SELECT,
      });
    } catch (error) {
      this.rethrowPrisma(error);
    }
  }

  async updateStatus(actor: Actor, userId: string, status: UserStatus) {
    this.assertStaff(actor);
    await this.findById(userId);

    return this.prisma.user.update({
      where: { id: userId },
      data: { status },
      select: USER_PUBLIC_SELECT,
    });
  }

  async listAddresses(actor: Actor, userId: string) {
    this.assertCanAccessUser(actor, userId);
    await this.findById(userId);

    return this.prisma.address.findMany({
      where: { userId },
      select: ADDRESS_SELECT,
      orderBy: [{ isDefault: 'desc' }, { receiverName: 'asc' }],
    });
  }

  async getAddress(actor: Actor, userId: string, addressId: string) {
    this.assertCanAccessUser(actor, userId);
    return this.findOwnedAddress(userId, addressId);
  }

  async createAddress(actor: Actor, userId: string, dto: CreateAddressDto) {
    this.assertCanAccessUser(actor, userId);
    await this.findById(userId);

    return this.withDefaultAddressLock(userId, async (tx) => {
      const count = await tx.address.count({ where: { userId } });
      const makeDefault = dto.isDefault === true || count === 0;

      if (makeDefault) {
        await tx.address.updateMany({
          where: { userId, isDefault: true },
          data: { isDefault: false },
        });
      }

      return tx.address.create({
        data: {
          userId,
          receiverName: dto.receiverName,
          phone: dto.phone,
          line1: dto.line1,
          ward: dto.ward,
          district: dto.district,
          province: dto.province,
          postalCode: dto.postalCode,
          isDefault: makeDefault,
        },
        select: ADDRESS_SELECT,
      });
    });
  }

  async updateAddress(
    actor: Actor,
    userId: string,
    addressId: string,
    dto: UpdateAddressDto,
  ) {
    this.assertCanAccessUser(actor, userId);
    await this.findOwnedAddress(userId, addressId);
    const data = this.toAddressUpdateData(dto);

    return this.withDefaultAddressLock(userId, async (tx) => {
      if (dto.isDefault === true) {
        await tx.address.updateMany({
          where: { userId, isDefault: true, NOT: { id: addressId } },
          data: { isDefault: false },
        });
        data.isDefault = true;
      }

      return tx.address.update({
        where: { id: addressId },
        data,
        select: ADDRESS_SELECT,
      });
    });
  }

  async deleteAddress(actor: Actor, userId: string, addressId: string) {
    this.assertCanAccessUser(actor, userId);
    const address = await this.findOwnedAddress(userId, addressId);

    return this.withDefaultAddressLock(userId, async (tx) => {
      await tx.address.delete({ where: { id: addressId } });

      if (address.isDefault) {
        const next = await tx.address.findFirst({
          where: { userId },
          select: { id: true },
          orderBy: { receiverName: 'asc' },
        });
        if (next) {
          await tx.address.update({
            where: { id: next.id },
            data: { isDefault: true },
          });
        }
      }

      return { deleted: true, id: addressId };
    });
  }

  async setDefaultAddress(actor: Actor, userId: string, addressId: string) {
    this.assertCanAccessUser(actor, userId);
    await this.findOwnedAddress(userId, addressId);

    return this.withDefaultAddressLock(userId, async (tx) => {
      await tx.address.updateMany({
        where: { userId, isDefault: true },
        data: { isDefault: false },
      });

      return tx.address.update({
        where: { id: addressId },
        data: { isDefault: true },
        select: ADDRESS_SELECT,
      });
    });
  }

  private async findOwnedAddress(userId: string, addressId: string) {
    const address = await this.prisma.address.findUnique({
      where: { id: addressId },
      select: ADDRESS_SELECT,
    });
    if (!address || address.userId !== userId) {
      throw new NotFoundException(`Address with ID ${addressId} not found`);
    }
    return address;
  }

  private async withDefaultAddressLock<T>(
    userId: string,
    work: (tx: TxClient) => Promise<T>,
  ): Promise<T> {
    const maxAttempts = 3;
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;
            return work(tx);
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
        );
      } catch (error) {
        lastError = error;
        if (this.isRetryableTx(error) && attempt < maxAttempts) {
          continue;
        }
        this.rethrowPrisma(error);
      }
    }

    throw lastError;
  }

  private toProfileUpdateData(dto: UpdateProfileDto): Prisma.UserUpdateInput {
    const data: Prisma.UserUpdateInput = {};
    if (dto.email !== undefined) data.email = dto.email;
    if (dto.fullName !== undefined) data.fullName = dto.fullName;
    if (dto.phone !== undefined) data.phone = dto.phone;

    if (Object.keys(data).length === 0) {
      throw new BadRequestException(
        'No updatable profile fields were provided',
      );
    }
    return data;
  }

  private toAddressUpdateData(
    dto: UpdateAddressDto,
  ): Prisma.AddressUpdateInput {
    const data: Prisma.AddressUpdateInput = {};
    if (dto.receiverName !== undefined) data.receiverName = dto.receiverName;
    if (dto.phone !== undefined) data.phone = dto.phone;
    if (dto.line1 !== undefined) data.line1 = dto.line1;
    if (dto.ward !== undefined) data.ward = dto.ward;
    if (dto.district !== undefined) data.district = dto.district;
    if (dto.province !== undefined) data.province = dto.province;
    if (dto.postalCode !== undefined) data.postalCode = dto.postalCode;
    if (dto.isDefault === false) {
      throw new BadRequestException(
        'Clearing default is not allowed; set another address as default instead',
      );
    }

    if (Object.keys(data).length === 0 && dto.isDefault !== true) {
      throw new BadRequestException(
        'No updatable address fields were provided',
      );
    }
    return data;
  }

  private assertCanAccessUser(actor: Actor, userId: string) {
    if (actor.id === userId || isStaff(actor)) {
      return;
    }
    throw new ForbiddenException('You can only access your own user data');
  }

  private assertStaff(actor: Actor) {
    if (!isStaff(actor)) {
      throw new ForbiddenException('Staff role required');
    }
  }

  private isRetryableTx(error: unknown): boolean {
    return (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      (error.code === 'P2034' || error.code === 'P2028')
    );
  }

  private rethrowPrisma(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2002') {
        const target = Array.isArray(error.meta?.target)
          ? error.meta.target.join(', ')
          : 'field';
        throw new ConflictException(`Unique constraint failed on ${target}`);
      }
      if (error.code === 'P2025') {
        throw new NotFoundException('Record not found');
      }
    }
    throw error;
  }
}
