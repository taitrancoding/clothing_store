import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { CreateCategoryDto } from './dto/create-category.dto';
import { UpdateCategoryDto } from './dto/update-category.dto';
import slugify from 'slugify';

@Injectable()
export class CategoryService {
  constructor(private readonly prisma: PrismaService) {}

  async create(dto: CreateCategoryDto) {
    const baseSlug = slugify(dto.name, {
      lower: true,
      strict: true,
      locale: 'vi',
    });
    let slug = baseSlug;
    let existing = await this.prisma.category.findUnique({ where: { slug } });

    let counter = 1;
    while (existing) {
      slug = `${baseSlug}-${counter}`;
      existing = await this.prisma.category.findUnique({ where: { slug } });
      counter++;
    }

    const category = await this.prisma.category.create({
      data: {
        name: dto.name,
        slug,
        description: dto.description,
      },
    });
    return { message: 'Tạo danh mục thành công', data: category };
  }

  async findAll() {
    const categories = await this.prisma.category.findMany({
      orderBy: { createdAt: 'desc' },
    });
    return { data: categories };
  }

  async findOne(id: string) {
    const category = await this.prisma.category.findUnique({
      where: { id },
      include: { products: true },
    });

    if (!category) {
      throw new NotFoundException(`Không tìm thấy danh mục với ID: ${id}`);
    }
    return { data: category };
  }

  async update(id: string, dto: UpdateCategoryDto) {
    await this.findOne(id);

    let newSlug = undefined;
    if (dto.name) {
      const baseSlug = slugify(dto.name, {
        lower: true,
        strict: true,
        locale: 'vi',
      });
      let slug = baseSlug;
      let check = await this.prisma.category.findFirst({
        where: { slug, NOT: { id } },
      });

      let counter = 1;
      while (check) {
        slug = `${baseSlug}-${counter}`;
        check = await this.prisma.category.findFirst({
          where: { slug, NOT: { id } },
        });
        counter++;
      }
      newSlug = slug;
    }

    const updated = await this.prisma.category.update({
      where: { id },
      data: {
        name: dto.name,
        slug: newSlug,
        description: dto.description,
      },
    });
    return { message: 'Cập nhật danh mục thành công', data: updated };
  }

  async remove(id: string) {
    await this.findOne(id);
    await this.prisma.category.delete({ where: { id } });
    return { message: 'Xóa danh mục thành công' };
  }
}
