import { Injectable } from '@nestjs/common';

// Quyết định cái thời gian tránh bị chênh lệch với PostgreSQL
export abstract class Clock {
  abstract now(): Date;
}

@Injectable()
export class SystemClock extends Clock {
  now(): Date {
    return new Date();
  }
}
