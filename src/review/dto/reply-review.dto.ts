import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class ReplyReviewDto {
  @IsString({ message: 'Nội dung phản hồi phải là chuỗi ký tự' })
  @IsNotEmpty({ message: 'Nội dung phản hồi không được để trống' })
  @MaxLength(1000, { message: 'Nội dung phản hồi tối đa 1000 ký tự' })
  sellerReply: string;
}
