import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';
import { QueryUsersDto } from './dto/query-users.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { UpdateUserStatusDto } from './dto/update-user-status.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Actor } from './identity/actor';
import { CurrentActor } from './identity/current-actor.decorator';
import { UsersService } from './users.service';
import { ApiBearerAuth, ApiTags, ApiOperation } from '@nestjs/swagger';
import { Roles, Role } from '../auth/decorators/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';

const UuidParam = new ParseUUIDPipe({ version: '4' });

@ApiTags('Users')
@ApiBearerAuth('access-token')
@Controller('users')
@UseGuards(JwtAuthGuard)
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get('me')
  @ApiOperation({ summary: 'Xem thông tin' })
  getMe(@CurrentActor() actor: Actor) {
    return this.usersService.getProfile(actor, actor.id);
  }

  @Patch('me')
  @ApiOperation({ summary: 'Cập nhật thông tin' })
  updateMe(@CurrentActor() actor: Actor, @Body() dto: UpdateProfileDto) {
    return this.usersService.updateProfile(actor, actor.id, dto);
  }

  @Get()
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: 'Xem danh sách User (Admin)' })
  listUsers(@CurrentActor() actor: Actor, @Query() query: QueryUsersDto) {
    return this.usersService.listUsers(actor, query);
  }

  @Get(':id')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: 'Xem chi tiết user theo ID (Admin)' })
  getUser(@CurrentActor() actor: Actor, @Param('id', UuidParam) id: string) {
    return this.usersService.getProfile(actor, id);
  }

  @Patch(':id')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: 'Cập nhật thông tin User theo ID (Admin)' })
  updateUser(
    @CurrentActor() actor: Actor,
    @Param('id', UuidParam) id: string,
    @Body() dto: UpdateProfileDto,
  ) {
    return this.usersService.updateProfile(actor, id, dto);
  }

  @Patch(':id/status')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: 'Cập nhật trạng thái User (Admin)' })
  updateUserStatus(
    @CurrentActor() actor: Actor,
    @Param('id', UuidParam) id: string,
    @Body() dto: UpdateUserStatusDto,
  ) {
    return this.usersService.updateStatus(actor, id, dto.status);
  }
}
