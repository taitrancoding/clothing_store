import { Injectable, NotFoundException } from '@nestjs/common';
import { CreateBrandDto } from './dto/create-brand.dto';
import { UpdateBrandDto } from './dto/update-brand.dto';
import { PrismaService } from '../../prisma/prisma.service';
import slugify from 'slugify';
import { handlePrismaError } from '../../prisma/prisma-error.util';

@Injectable()
export class BrandService {
  constructor(private readonly prisma: PrismaService) {}

  async create(dto: CreateBrandDto) {
    try {
      const baseSlug = slugify(dto.name, {
        lower: true,
        strict: true,
        locale: 'vi',
      });
      let slug = baseSlug;
      let existing = await this.prisma.brand.findUnique({ where: { slug } });

      let counter = 1;
      while (existing) {
        slug = `${baseSlug}-${counter}`;
        existing = await this.prisma.brand.findUnique({ where: { slug } });
        counter++;
      }

      const brand = await this.prisma.brand.create({
        data: {
          name: dto.name,
          slug,
          description: dto.description,
          logo: dto.logo,
        },
      });
      return { message: 'Tạo thương hiệu thành công', data: brand };
    } catch (error) {
      handlePrismaError(error);
    }
  }

  async findAll() {
    try {
      const brands = await this.prisma.brand.findMany({
        orderBy: { createdAt: 'desc' },
      });
      return { data: brands };
    } catch (error) {
      handlePrismaError(error);
    }
  }

  async findOne(id: string) {
    try {
      const brand = await this.prisma.brand.findUnique({
        where: { id },
        include: { products: true },
      });

      if (!brand) {
        throw new NotFoundException(
          ` Không tìm thấy thương hiệu với ID: ${id}`,
        );
      }

      return { data: brand };
    } catch (error) {
      if (error instanceof NotFoundException) throw error;
      handlePrismaError(error);
    }
  }

  async update(id: string, dto: UpdateBrandDto) {
    await this.findOne(id);

    try {
      let newSlug = undefined;
      if (dto.name) {
        const baseSlug = slugify(dto.name, {
          lower: true,
          strict: true,
          locale: 'vi',
        });
        let slug = baseSlug;
        let check = await this.prisma.brand.findFirst({
          where: { slug, NOT: { id } },
        });

        let counter = 1;
        while (check) {
          slug = `${baseSlug}-${counter}`;
          check = await this.prisma.brand.findFirst({
            where: { slug, NOT: { id } },
          });
          counter++;
        }
        newSlug = slug;
      }

      const updated = await this.prisma.brand.update({
        where: { id },
        data: {
          name: dto.name,
          slug: newSlug,
          description: dto.desciption,
          logo: dto.logo,
        },
      });
      return { message: 'Cập nhật thương hiệu thành công', data: updated };
    } catch (error) {
      if (error instanceof NotFoundException) throw error;
      handlePrismaError(error);
    }
  }

  async remove(id: string) {
    await this.findOne(id);
    try {
      await this.prisma.brand.delete({ where: { id } });
      return { message: 'Xóa thương hiệu thành công' };
    } catch (error) {
      if (error instanceof NotFoundException) throw error;
      handlePrismaError(error);
    }
  }
}
