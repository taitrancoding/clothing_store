import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role, Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Actor } from '../users/identity/actor';
import { CurrentActor } from '../users/identity/current-actor.decorator';
import { ProductService } from './product.service';

/**
 * API quản lý sản phẩm của chủ shop
 * Guard cấp class: mọi route ở đây cần đăng nhập và role SELLER; quyền trên từng sản phẩm
 * vẫn do ProductService kiểm tra (chỉ chủ shop sở hữu sản phẩm).
 */
@ApiTags('Seller Products')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.SELLER)
@Controller('seller/products')
export class SellerProductController {
  constructor(private readonly productService: ProductService) {}

  @Get(':id')
  @ApiOperation({
    summary: 'Chi tiết sản phẩm để chủ shop sửa (mọi trạng thái, mọi biến thể)',
  })
  findOneForOwner(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.productService.findOneForOwner(actor.id, id);
  }
}
