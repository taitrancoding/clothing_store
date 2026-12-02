import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Actor } from '../users/identity/actor';
import { CurrentActor } from '../users/identity/current-actor.decorator';
import { CreateReviewDto } from './dto/create-review.dto';
import { UpdateReviewDto } from './dto/update-review.dto';
import { ReviewService } from './review.service';
import { Role, Roles } from '../auth/decorators/roles.decorator';
import { ReplyReviewDto } from './dto/reply-review.dto';

@ApiTags('Reviews')
@Controller('reviews')
export class ReviewController {
  constructor(private readonly reviewService: ReviewService) {}

  @Post()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @ApiBearerAuth('access-token')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Tạo đánh giá sản phẩm cho đơn hàng đã giao (DELIVERED)',
  })
  create(@CurrentActor() actor: Actor, @Body() dto: CreateReviewDto) {
    return this.reviewService.createReview(actor.id, dto);
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Cập nhật đánh giá của bản thân' })
  update(
    @CurrentActor() actor: Actor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateReviewDto,
  ) {
    return this.reviewService.updateReview(actor.id, id, dto);
  }

  @Get('product/:productId')
  @ApiOperation({
    summary:
      'Lấy danh sách đánh giá theo sản phẩm (hỗ trợ lọc rating, hasImages)',
  })
  findByProduct(
    @Param('productId', new ParseUUIDPipe()) productId: string,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
    @Query('rating') rating?: number,
    @Query('hasImages') hasImages?: string,
  ) {
    return this.reviewService.findByProduct(productId, {
      page,
      limit,
      rating,
      hasImages,
    });
  }

  @Patch(':id/reply')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @ApiBearerAuth('access-token')
  @Roles(Role.SELLER, Role.ADMIN, Role.MANAGER)
  @ApiOperation({ summary: 'Seller phản hồi đánh giá của khách hàng' })
  reply(
    @CurrentActor() actor: Actor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReplyReviewDto,
  ) {
    return this.reviewService.replyReview(actor.id, actor.roles ?? [], id, dto);
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Xóa đánh giá' })
  remove(
    @CurrentActor() actor: Actor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.reviewService.removeReview(actor.id, actor.roles ?? [], id);
  }
}
