import { Controller, Get, Param } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ShopService } from './shop.service';

@ApiTags('Shops')
@Controller('shops')
export class PublicShopController {
  constructor(private readonly shopService: ShopService) {}

  @Get(':slug')
  @ApiOperation({
    summary: 'Trang cửa hàng công khai theo slug (chỉ shop ACTIVE)',
    description:
      'Sản phẩm của shop lấy qua GET /products?shopId=<id>&page&limit&sort.',
  })
  findPublicBySlug(@Param('slug') slug: string) {
    return this.shopService.findPublicBySlug(slug);
  }
}
