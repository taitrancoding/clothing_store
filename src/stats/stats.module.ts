import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { AuthModule } from '../auth/auth.module';
import { AdminStatsController } from './admin-stats.controller';
import { SellerStatsController } from './seller-stats.controller';
import { StatsService } from './stats.service';

@Module({
  imports: [PrismaModule, AuthModule],
  controllers: [AdminStatsController, SellerStatsController],
  providers: [StatsService],
})
export class StatsModule {}
