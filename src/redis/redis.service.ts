import {
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  Logger,
} from '@nestjs/common';
import Redis from 'ioredis';

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private client: Redis;

  onModuleInit() {
    this.client = new Redis({
      host: process.env.REDIS_HOST,
      port: Number(process.env.REDIS_PORT),
    });

    this.client.on('connect', () => {
      this.logger.log('Kết nối thành công tới Redis container');
    });

    this.client.on('error', (err) => {
      this.logger.log('Kết nối Redis thất bại', err);
    });
  }

  onModuleDestroy() {
    if (this.client) {
      this.client.quit();
      this.logger.log('Đã ngắt kết nối Redis an toàn');
    }
  }

  getClient(): Redis {
    return this.client;
  }
}
