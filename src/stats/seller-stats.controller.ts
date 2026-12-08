import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role, Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Actor } from '../users/identity/actor';
import { CurrentActor } from '../users/identity/current-actor.decorator';
import { QueryStatsDto } from './dto/query-stats.dto';
import { StatsService } from './stats.service';

@ApiTags('Stats')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.SELLER)
@Controller('seller/stats')
export class SellerStatsController {
  constructor(private readonly statsService: StatsService) {}

  @Get()
  @ApiOperation({
    summary:
      'Seller: thống kê shop ACTIVE của chính mình (chỉ tính dòng hàng thuộc shop)',
  })
  getStats(@CurrentActor() actor: Actor, @Query() query: QueryStatsDto) {
    return this.statsService.getSellerStats(actor.id, query);
  }
}
