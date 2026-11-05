import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../generated/prisma';

// Chuyển hóa mã lỗi thô thành Http Exception
export function handlePrismaError(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    switch (error.code) {
      case 'P2002': {
        const target = Array.isArray(error.meta?.target)
          ? error.meta.target.join(', ')
          : 'field';
        throw new ConflictException(`Xung đột dữ liệu tại trường: ${target}`);
      }
      case 'P2025': {
        throw new NotFoundException('Không tìm thấy bản ghi tương ứng');
      }
      case 'P2003': {
        throw new BadRequestException(
          'Tham chiếu dữ liệu không hợp lệ (Foreign key constraint failed)',
        );
      }
      case 'P2034':
      case 'P2028': {
        throw new ConflictException(
          'Hệ thống đang bận hoặc xảy ra xung dột giao dịch đồng thời. Vui lòng thử lại sao ít phút',
        );
      }
      default:
        break;
    }
  }
  throw error;
}

// Kiểm tra xem cái lỗi Prisma đó có phải là loại có thể retry lại không
export function isRetryablePrismaError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    (error.code === 'P2034' || error.code === 'P2028')
  );
}
