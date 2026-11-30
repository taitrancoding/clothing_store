import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { CancellationReason } from '../../../generated/prisma';

export class CancelOrderDto {
  @IsEnum(CancellationReason, {
    message: 'Lý do hủy đơn không hợp lệ',
  })
  reasonCode: CancellationReason;

  @ValidateIf(
    (dto: CancelOrderDto) => dto.reasonCode === CancellationReason.OTHER,
  )
  @IsString({ message: 'Vui lòng nhập chi tiết lý do hủy đơn' })
  @MaxLength(1000)
  reasonDetail?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(6, { message: 'Tối đa 6 tệp minh chứng (ảnh/video)' })
  @IsString({ each: true })
  evidenceUrls?: string[];
}
