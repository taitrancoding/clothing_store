import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsEnum,
  IsIn,
  IsISO8601,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { applyDecorators } from '@nestjs/common';
import { SettlementChannel } from '../../../generated/prisma';

/** Số tiền nhận dạng chuỗi chữ số, 1 đến 999.999.999.999.999đ. */
const IsMoney = () =>
  Matches(/^[1-9][0-9]{0,14}$/, {
    message: 'Số tiền phải là chuỗi chữ số từ 1 đến 999999999999999',
  });

const IsText = (max: number, message: string) =>
  applyDecorators(
    IsString({ message }),
    Matches(/\S/, { message }),
    MaxLength(max),
  );

const IsMoment = () =>
  IsISO8601(
    { strict: true },
    { message: 'Thời điểm phải theo định dạng ISO 8601' },
  );

export class AllocationItemDto {
  @IsUUID()
  orderId: string;

  @IsMoney()
  amount: string;

  @IsText(500, 'Vui lòng nhập lý do phân bổ')
  reason: string;
}

export class AllocateReceiptDto {
  @IsUUID()
  requestId: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ArrayUnique((item: AllocationItemDto) => item?.orderId, {
    message: 'Mỗi đơn chỉ được xuất hiện một lần',
  })
  @ValidateNested({ each: true })
  @Type(() => AllocationItemDto)
  allocations: AllocationItemDto[];

  /** Bắt buộc khi nội dung chuyển khoản không chứa mã thanh toán của khách. */
  @IsOptional()
  @IsText(500, 'Chứng cứ xác định khách không được để trống')
  customerEvidence?: string;
}

class ReceiptFieldsDto {
  @IsUUID()
  requestId: string;

  @IsEnum(SettlementChannel, { message: 'Loại tiền không hợp lệ' })
  kind: SettlementChannel;

  @IsText(120, 'Vui lòng nhập mã giao dịch ngân hàng')
  bankReference: string;

  @IsMoney()
  amount: string;

  @IsMoment()
  receivedAt: string;

  @IsOptional()
  @IsUUID()
  receivingBankAccountId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  transferContent?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @IsOptional()
  @IsUUID()
  distinctFromReceiptId?: string;

  @IsOptional()
  @IsText(500, 'Chứng cứ hai giao dịch khác nhau không được để trống')
  distinctEvidence?: string;

  @IsOptional()
  @IsText(500, 'Chứng cứ xác định khách không được để trống')
  customerEvidence?: string;

  @IsArray()
  @ArrayMaxSize(50)
  @ArrayUnique((item: AllocationItemDto) => item?.orderId, {
    message: 'Mỗi đơn chỉ được xuất hiện một lần',
  })
  @ValidateNested({ each: true })
  @Type(() => AllocationItemDto)
  allocations: AllocationItemDto[];
}

export class RecordReceiptDto extends ReceiptFieldsDto {}

export class VoidReceiptDto {
  @IsUUID()
  requestId: string;

  @IsText(500, 'Vui lòng nhập lý do')
  reason: string;

  @IsText(500, 'Vui lòng nhập chứng cứ')
  evidence: string;

  /** Tổng nghĩa vụ hoàn ADMIN đang thấy trên giao dịch này; "0" khi không có. */
  @Matches(/^(0|[1-9][0-9]{0,14})$/)
  expectedLiabilityTotal: string;
}

export class CorrectReceiptDto extends ReceiptFieldsDto {
  @IsText(500, 'Vui lòng nhập lý do')
  reason: string;

  @IsText(500, 'Vui lòng nhập chứng cứ')
  evidence: string;

  @Matches(/^(0|[1-9][0-9]{0,14})$/)
  expectedLiabilityTotal: string;
}

export class ReasonDto {
  @IsText(500, 'Vui lòng nhập lý do')
  reason: string;
}

export class TransferLiabilityDto {
  @IsUUID()
  requestId: string;

  @IsUUID()
  toOrderId: string;

  @IsMoney()
  amount: string;

  @IsText(500, 'Vui lòng nhập lý do')
  reason: string;

  @IsText(500, 'Vui lòng nhập chứng cứ khách đồng ý')
  evidence: string;
}

export class CorrectLiabilityDto {
  @IsUUID()
  requestId: string;

  @IsMoney()
  amount: string;

  @IsText(500, 'Vui lòng nhập lý do')
  reason: string;

  @IsText(500, 'Vui lòng nhập chứng cứ')
  evidence: string;
}

export class AcceptOverpaymentDto {
  @IsUUID()
  requestId: string;

  /** Tổng tiền đơn đã nhận mà ADMIN đang thấy. */
  @IsMoney()
  expectedTotal: string;

  @IsText(500, 'Vui lòng nhập lý do')
  reason: string;
}

export class DuplicateSettlementDto {
  @IsUUID()
  requestId: string;

  /** Giao dịch đến sau, chưa phân bổ cho đơn này. */
  @IsUUID()
  receiptId: string;

  @IsText(500, 'Vui lòng nhập lý do')
  reason: string;

  @IsText(500, 'Vui lòng nhập chứng cứ')
  evidence: string;
}

export class SaveRefundRecipientDto {
  @IsText(20, 'Vui lòng nhập mã ngân hàng')
  bankCode: string;

  @Matches(/^[0-9\s.-]{6,50}$/, { message: 'Số tài khoản không hợp lệ' })
  accountNumber: string;

  @IsText(120, 'Vui lòng nhập tên chủ tài khoản')
  accountHolder: string;
}

export class OpenRefundDto {
  @IsUUID()
  idempotencyKey: string;

  @IsUUID()
  liabilityId: string;

  @IsMoney()
  amount: string;

  @IsOptional()
  @IsUUID()
  sourceBankAccountId?: string;
}

export class SucceedRefundDto {
  @IsText(120, 'Vui lòng nhập mã giao dịch hoàn tiền')
  bankReference: string;

  @IsMoment()
  transferredAt: string;

  /** Khóa của chứng từ trong nơi lưu riêng tư; không nhận đường dẫn hay URL công khai. */
  @Matches(/^[A-Za-z0-9._-]{1,200}$/, {
    message: 'Khóa chứng từ không hợp lệ, không dùng đường dẫn hoặc URL',
  })
  proofKey: string;
}

export class ReturnRefundDto {
  @IsText(120, 'Vui lòng nhập mã giao dịch ngân hàng trả lại')
  returnedReference: string;

  @IsMoment()
  returnedAt: string;
}

export const PAYMENT_ISSUE_GROUPS = [
  'REFUND_DUE',
  'REFUND_IN_PROGRESS',
  'UNVERIFIED',
  'SHORT',
  'EXCESS_TO_REVIEW',
  'AWAITING_CHECK',
  'COD_REVIEW',
  'PAID_TO_PROCESS',
  'ADJUSTED',
  'UNALLOCATED',
] as const;
export type PaymentIssueGroup = (typeof PAYMENT_ISSUE_GROUPS)[number];

export class PageQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class PaymentIssuesQueryDto extends PageQueryDto {
  @IsIn(PAYMENT_ISSUE_GROUPS)
  group: PaymentIssueGroup;
}

export class ReceiptsQueryDto extends PageQueryDto {
  @IsOptional()
  @IsMoment()
  from?: string;

  @IsOptional()
  @IsMoment()
  to?: string;

  @IsOptional()
  @IsUUID()
  receivingBankAccountId?: string;

  @IsOptional()
  @IsIn(['true', 'false'])
  voided?: 'true' | 'false';

  @IsOptional()
  @IsNotEmpty()
  @MaxLength(120)
  bankReference?: string;
}
