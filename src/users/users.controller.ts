import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CreateAddressDto } from './dto/create-address.dto';
import { QueryUsersDto } from './dto/query-users.dto';
import { UpdateAddressDto } from './dto/update-address.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { UpdateUserStatusDto } from './dto/update-user-status.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Actor } from './identity/actor';
import { CurrentActor } from './identity/current-actor.decorator';
import { UsersService } from './users.service';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';

const UuidParam = new ParseUUIDPipe({ version: '4' });

@ApiTags('Users')
@ApiBearerAuth('access-token')
@Controller('users')
@UseGuards(JwtAuthGuard)
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get('me')
  getMe(@CurrentActor() actor: Actor) {
    return this.usersService.getProfile(actor, actor.id);
  }

  @Patch('me')
  updateMe(@CurrentActor() actor: Actor, @Body() dto: UpdateProfileDto) {
    return this.usersService.updateProfile(actor, actor.id, dto);
  }

  @Get('me/addresses')
  listMyAddresses(@CurrentActor() actor: Actor) {
    return this.usersService.listAddresses(actor, actor.id);
  }

  @Post('me/addresses')
  createMyAddress(@CurrentActor() actor: Actor, @Body() dto: CreateAddressDto) {
    return this.usersService.createAddress(actor, actor.id, dto);
  }

  @Get('me/addresses/:addressId')
  getMyAddress(
    @CurrentActor() actor: Actor,
    @Param('addressId', UuidParam) addressId: string,
  ) {
    return this.usersService.getAddress(actor, actor.id, addressId);
  }

  @Patch('me/addresses/:addressId')
  updateMyAddress(
    @CurrentActor() actor: Actor,
    @Param('addressId', UuidParam) addressId: string,
    @Body() dto: UpdateAddressDto,
  ) {
    return this.usersService.updateAddress(actor, actor.id, addressId, dto);
  }

  @Delete('me/addresses/:addressId')
  @HttpCode(200)
  deleteMyAddress(
    @CurrentActor() actor: Actor,
    @Param('addressId', UuidParam) addressId: string,
  ) {
    return this.usersService.deleteAddress(actor, actor.id, addressId);
  }

  @Post('me/addresses/:addressId/default')
  setMyDefaultAddress(
    @CurrentActor() actor: Actor,
    @Param('addressId', UuidParam) addressId: string,
  ) {
    return this.usersService.setDefaultAddress(actor, actor.id, addressId);
  }

  @Get()
  listUsers(@CurrentActor() actor: Actor, @Query() query: QueryUsersDto) {
    return this.usersService.listUsers(actor, query);
  }

  @Get(':id')
  getUser(@CurrentActor() actor: Actor, @Param('id', UuidParam) id: string) {
    return this.usersService.getProfile(actor, id);
  }

  @Patch(':id')
  updateUser(
    @CurrentActor() actor: Actor,
    @Param('id', UuidParam) id: string,
    @Body() dto: UpdateProfileDto,
  ) {
    return this.usersService.updateProfile(actor, id, dto);
  }

  @Patch(':id/status')
  updateUserStatus(
    @CurrentActor() actor: Actor,
    @Param('id', UuidParam) id: string,
    @Body() dto: UpdateUserStatusDto,
  ) {
    return this.usersService.updateStatus(actor, id, dto.status);
  }

  @Get(':id/addresses')
  listUserAddresses(
    @CurrentActor() actor: Actor,
    @Param('id', UuidParam) id: string,
  ) {
    return this.usersService.listAddresses(actor, id);
  }

  @Post(':id/addresses')
  createUserAddress(
    @CurrentActor() actor: Actor,
    @Param('id', UuidParam) id: string,
    @Body() dto: CreateAddressDto,
  ) {
    return this.usersService.createAddress(actor, id, dto);
  }

  @Get(':id/addresses/:addressId')
  getUserAddress(
    @CurrentActor() actor: Actor,
    @Param('id', UuidParam) id: string,
    @Param('addressId', UuidParam) addressId: string,
  ) {
    return this.usersService.getAddress(actor, id, addressId);
  }

  @Patch(':id/addresses/:addressId')
  updateUserAddress(
    @CurrentActor() actor: Actor,
    @Param('id', UuidParam) id: string,
    @Param('addressId', UuidParam) addressId: string,
    @Body() dto: UpdateAddressDto,
  ) {
    return this.usersService.updateAddress(actor, id, addressId, dto);
  }

  @Delete(':id/addresses/:addressId')
  @HttpCode(200)
  deleteUserAddress(
    @CurrentActor() actor: Actor,
    @Param('id', UuidParam) id: string,
    @Param('addressId', UuidParam) addressId: string,
  ) {
    return this.usersService.deleteAddress(actor, id, addressId);
  }

  @Post(':id/addresses/:addressId/default')
  setUserDefaultAddress(
    @CurrentActor() actor: Actor,
    @Param('id', UuidParam) id: string,
    @Param('addressId', UuidParam) addressId: string,
  ) {
    return this.usersService.setDefaultAddress(actor, id, addressId);
  }
}
