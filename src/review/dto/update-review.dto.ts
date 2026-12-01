import { PartialType, PickType } from '@nestjs/mapped-types';
import { CreateReviewDto } from './create-review.dto';

export class UpdateReviewDto extends PartialType(
  PickType(CreateReviewDto, ['rating', 'comment', 'images'] as const),
) {}
