import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  UseGuards,
} from '@nestjs/common';
import { CreateAddressDto } from './dto/create-address.dto';
import { UpdateAddressDto } from './dto/update-address.dto';
import { AddressService } from './address.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentActor } from '../users/identity/current-actor.decorator';
import { Actor } from '../users/identity/actor';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';

@ApiTags('Addresses')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard)
@Controller('addresses')
export class AddressController {
  constructor(private readonly addressService: AddressService) {}

  @Post()
  @ApiOperation({ summary: 'Thêm mới địa chỉ nhận hàng' })
  create(@CurrentActor() actor: Actor, @Body() dto: CreateAddressDto) {
    return this.addressService.create(actor.id, dto);
  }

  @Get()
  @ApiOperation({ summary: 'Lấy danh sách sổ địa chỉ của tôi' })
  findAll(@CurrentActor() actor: Actor) {
    return this.addressService.findAll(actor.id);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Xem chi tiết 1 địa chỉ theo ID' })
  findOne(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.addressService.findOne(actor.id, id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Cập nhật thông tin địa chỉ' })
  update(
    @CurrentActor() actor: Actor,
    @Param('id') id: string,
    @Body() dto: UpdateAddressDto,
  ) {
    return this.addressService.update(actor.id, id, dto);
  }

  @Patch(':id/default')
  @ApiOperation({ summary: 'Đặt 1 địa chỉ làm mặc định' })
  setDefault(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.addressService.setDefault(actor.id, id);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Xóa 1 địa chỉ khỏi danh sách địa chỉ' })
  remove(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.addressService.remove(actor.id, id);
  }
}
