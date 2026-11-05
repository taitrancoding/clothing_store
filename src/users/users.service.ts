import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { Prisma, UserStatus } from '../../generated/prisma';
import { QueryUsersDto } from './dto/query-users.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { Actor, isStaff } from './identity/actor';
import { USER_PUBLIC_SELECT } from './user.constants';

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

  private assertCanAccessUser(actor: Actor, userId: string) {
    if (actor.id === userId || isStaff(actor)) {
      return;
    }
    throw new ForbiddenException(
      'Bạn chỉ có thể truy cập dữ liệu của chính mình',
    );
  }

  private assertStaff(actor: Actor) {
    if (!isStaff(actor)) {
      throw new ForbiddenException('Staff role required');
    }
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
