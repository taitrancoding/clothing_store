import { Injectable, NotFoundException } from '@nestjs/common';
import { CreateBrandDto } from './dto/create-brand.dto';
import { UpdateBrandDto } from './dto/update-brand.dto';
import { PrismaService } from '../../prisma/prisma.service';
import slugify from 'slugify';

@Injectable()
export class BrandService {
  constructor(private readonly prisma: PrismaService) {}

  async create(dto: CreateBrandDto) {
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
      },
    });
    return { message: 'Tạo thương hiệu thành công', data: brand };
  }

  async findAll() {
    const brands = await this.prisma.brand.findMany({
      orderBy: { createdAt: 'desc' },
    });
    return { data: brands };
  }

  async findOne(id: string) {
    const brand = await this.prisma.brand.findUnique({
      where: { id },
      include: { products: true },
    });

    if (!brand) {
      throw new NotFoundException(` Không tìm thấy thương hiệu với ID: ${id}`);
    }

    return { data: brand };
  }

  async update(id: string, dto: UpdateBrandDto) {
    await this.findOne(id);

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
      },
    });
    return { message: 'Cập nhật thương hiệu thành công', data: updated };
  }

  async remove(id: string) {
    await this.findOne(id);
    await this.prisma.brand.delete({ where: { id } });
    return { message: 'Xóa thương hiệu thành công' };
  }
}
