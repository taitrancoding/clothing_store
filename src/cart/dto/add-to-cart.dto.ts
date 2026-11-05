import { IsInt, IsNotEmpty, IsUUID, Min } from 'class-validator';

export class AddToCartDto {
  @IsUUID('4', { message: 'ID sản phẩm không hợp lệ' })
  @IsNotEmpty({ message: 'Vui lòng cung cấp ID sản phẩm' })
  productVariantId: string;

  @IsInt({ message: 'Số lượng phải là một số nguyên' })
  @Min(1, { message: 'số lượng tối thiểu là 1' })
  quantity: number;
}
