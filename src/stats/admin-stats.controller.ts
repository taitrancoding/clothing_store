import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role, Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { QueryStatsDto } from './dto/query-stats.dto';
import { StatsService } from './stats.service';

@ApiTags('Stats')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN)
@Controller('admin/stats')
export class AdminStatsController {
  constructor(private readonly statsService: StatsService) {}

  @Get()
  @ApiOperation({
    summary:
      'Admin: thống kê toàn sàn (đơn theo trạng thái, doanh thu gộp đơn đã giao, top sản phẩm)',
  })
  getStats(@Query() query: QueryStatsDto) {
    return this.statsService.getAdminStats(query);
  }
}
