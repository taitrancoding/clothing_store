import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Patch,
  Delete,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiSecurity } from '@nestjs/swagger';
import { BrandService } from './brand.service';
import { CreateBrandDto } from './dto/create-brand.dto';
import { UpdateBrandDto } from './dto/update-brand.dto';

@ApiTags('Brands')
@Controller('brands')
export class BrandController {
  constructor(private readonly brandService: BrandService) {}

  @Post()
  @ApiSecurity('bearer')
  @ApiOperation({ summary: 'Tạo thương hiệu mới (Admin)' })
  create(@Body() dto: CreateBrandDto) {
    return this.brandService.create(dto);
  }

  @Get()
  @ApiOperation({ summary: 'Lấy tất cả thương hiệu sản phẩm' })
  findAll() {
    return this.brandService.findAll();
  }

  @Get()
  @ApiOperation({ summary: 'Lấy chi tiết thương hiệu theo ID' })
  findOne(@Param('id') id: string) {
    return this.brandService.findOne(id);
  }

  @Patch()
  @ApiSecurity('bearer')
  @ApiOperation({ summary: 'Cập nhật thương hiệu (Admin)' })
  update(@Param('id') id: string, @Body() dto: UpdateBrandDto) {
    return this.brandService.update(id, dto);
  }

  @Delete()
  @ApiSecurity('bearer')
  @ApiOperation({ summary: 'Xóa thương hiệu (Admin)' })
  remove(@Param('id') id: string) {
    return this.brandService.remove(id);
  }
}
