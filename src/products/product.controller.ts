import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  Delete,
  Query,
  HttpCode,
  HttpStatus,
  ParseUUIDPipe,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { ProductService } from '../products/product.service';
import { CreateProductDto } from './dto/create-product.dto';
import { UpdateProductDto } from './dto/update-product.dto';
import { QueryProductsDto } from './dto/query-products.dto';
import { Roles, Role } from '../auth/decorators/roles.decorator';
import { CurrentActor } from '../users/identity/current-actor.decorator';
import { Actor } from '../users/identity/actor';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';

@ApiTags('Products')
@Controller('products')
export class ProductController {
  constructor(private readonly productService: ProductService) {}

  @Post()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @ApiBearerAuth('access-token')
  @Roles(Role.ADMIN, Role.MANAGER, Role.SELLER)
  @ApiOperation({ summary: 'Tạo sản phẩm mới' })
  @HttpCode(HttpStatus.CREATED)
  create(
    @CurrentActor() actor: Actor,
    @Body() createProductDto: CreateProductDto,
  ) {
    return this.productService.create(actor.id, createProductDto);
  }

  @Get()
  @ApiOperation({
    summary:
      'Danh sách sản phẩm công khai (phân trang, tìm kiếm, lọc, sắp xếp)',
  })
  findAll(@Query() query: QueryProductsDto) {
    return this.productService.findAll(query);
  }

  @Get('slug/:slug')
  @ApiOperation({ summary: 'Chi tiết sản phẩm công khai theo slug' })
  findBySlug(@Param('slug') slug: string) {
    return this.productService.findBySlug(slug);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Chi tiết sản phẩm công khai theo ID' })
  findPublicById(@Param('id', ParseUUIDPipe) id: string) {
    return this.productService.findPublicById(id);
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN, Role.MANAGER, Role.SELLER)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Cập nhật sản phẩm' })
  update(
    @CurrentActor() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() updateProductDto: UpdateProductDto,
  ) {
    return this.productService.update(actor.id, id, updateProductDto);
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN, Role.MANAGER, Role.SELLER)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Xóa mềm sản phẩm (Đổi trạng thái ARCHIVED' })
  remove(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.productService.remove(actor.id, id);
  }
}
