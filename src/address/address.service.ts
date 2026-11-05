import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { CreateAddressDto } from './dto/create-address.dto';
import { UpdateAddressDto } from './dto/update-address.dto';
import { PrismaService } from '../../prisma/prisma.service';
import { Prisma } from '../../generated/prisma';
import {
  isRetryablePrismaError,
  handlePrismaError,
} from '../../prisma/prisma-error.util';

// Định nghĩa kiểu dữ liệu cho trasaction client để viết hàm bọc transaction
type TxClient = Prisma.TransactionClient;

@Injectable()
export class AddressService {
  constructor(private prisma: PrismaService) {}

  async create(userId: string, dto: CreateAddressDto) {
    return this.withDefaultAddressLock(userId, async (tx) => {
      // Kiểm tra xem đã có địa chỉ chưa, chưa thì set cái này làm isDefault
      const count = await tx.address.count({ where: { userId } });
      // Xem địa chỉ mới này có phải mặc định không
      const makeDefault = dto.isDefault === true || count === 0;

      // Nếu địa chỉ mới là mặc định thì reset các dịa chỉ cũ về false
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
      });
    });
  }

  //Lấy danh sách toàn bộ địa chỉ
  async findAll(userId: string) {
    return this.prisma.address.findMany({
      where: { userId },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
    });
  }

  // Xem chi tiết địa chỉ
  async findOne(userId: string, id: string) {
    const address = await this.prisma.address.findFirst({
      where: { id, userId },
    });

    if (!address) {
      throw new NotFoundException('Không tìm thấy địa chỉ này');
    }
    return address;
  }

  async update(userId: string, id: string, dto: UpdateAddressDto) {
    await this.findOne(userId, id);
    const data = this.toAddressUpdateData(dto);

    return this.withDefaultAddressLock(userId, async (tx) => {
      if (dto.isDefault === true) {
        await tx.address.updateMany({
          where: { userId, isDefault: true, NOT: { id } },
          data: { isDefault: false },
        });
        data.isDefault = true;
      }

      return tx.address.update({
        where: { id },
        data,
      });
    });
  }

  // Đặt 1 địa chỉ làm mặc định
  async setDefault(userId: string, id: string) {
    await this.findOne(userId, id);

    return this.withDefaultAddressLock(userId, async (tx) => {
      await tx.address.updateMany({
        where: { userId, isDefault: true },
        data: { isDefault: false },
      });

      return tx.address.update({
        where: { id },
        data: { isDefault: true },
      });
    });
  }

  async remove(userId: string, id: string) {
    const address = await this.findOne(userId, id);

    return this.withDefaultAddressLock(userId, async (tx) => {
      await tx.address.delete({ where: { id } });

      // Nếu xóa đúng địa chỉ đang là mặc định, tự động chọn 1 địa chỉ khác làm mặc định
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

      return { deleted: true, id };
    });
  }

  // ==========================================
  // CÁC HÀM BỔ TRỢ & BẢO MẬT HỆ THỐNG (PRIVATE)
  // ==========================================
  private async withDefaultAddressLock<T>(
    userId: string,
    work: (tx: TxClient) => Promise<T>,
  ): Promise<T> {
    const maxAttempts = 3;
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        // Mở một prisma transaction
        return await this.prisma.$transaction(
          async (tx) => {
            // dùng advisory lock theo user để sếp các request ghi dữ liệu cùng 1 lúc
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;
            return work(tx);
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
        );
      } catch (error) {
        lastError = error;
        // Nếu lỗi có thể retry được và chưa quá giới hạn thì continue
        if (isRetryablePrismaError(error) && attempt < maxAttempts) {
          continue;
        }
        handlePrismaError(error);
      }
    }
    throw lastError;
  }

  // Lọc và chuẩn hóa dữ liệu đầu vào từ UpdateAddressDto trước khi update db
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
    // Không cho khách hàng chọn isDefault để hủy trực tiếp
    if (dto.isDefault === false) {
      throw new BadRequestException(
        'Clearing default is not allowed; set another address as default instead',
      );
    }
    // Nếu request gủi lên hoàn toàn trống thì chặn lại báo lỗi
    if (Object.keys(data).length === 0 && dto.isDefault !== true) {
      throw new BadRequestException(
        'No updatable address fields were provided',
      );
    }
    return data;
  }
}
