import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
  Inject,
} from '@nestjs/common';
import { UserStatus } from '../../../generated/prisma';
import { PrismaService } from '../../../prisma/prisma.service';
import { Actor } from '../../users/identity/actor';
import { TokenService } from '../token.service';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly tokens: TokenService,
    private readonly prisma: PrismaService,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{
      headers: Record<string, string | string[] | undefined>;
      actor?: Actor;
    }>();

    const token = bearerToken(request.headers.authorization);
    if (!token) {
      throw new UnauthorizedException(
        'Missing or invalid Authorization Bearer token',
      );
    }

    let userId: string;
    try {
      const payload = this.tokens.verifyAccessToken(token);
      userId = payload.sub;
    } catch {
      throw new UnauthorizedException('Invalid or expired access token');
    }

    // Kiểm tra trong Redis cache
    const cacheKey = `user_status:${userId}`;
    const cacheActor = await this.cacheManager.get<Actor>(cacheKey);

    if (cacheActor) {
      // Nếu tìm thấy trong cache, gán actor từ cache vào request và trả về true
      request.actor = cacheActor;
      return true;
    }

    // Nếu không tìm thấy trong cache, truy vấn db
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        roles: true,
        status: true,
        emailVerifiedAt: true,
      },
    });

    if (!user || user.status !== UserStatus.ACTIVE || !user.emailVerifiedAt) {
      throw new UnauthorizedException('Invalid or expired access token');
    }

    const actor: Actor = { id: user.id, roles: user.roles };

    await this.cacheManager.set(cacheKey, actor, 60000);

    request.actor = actor;
    return true;
  }
}

function bearerToken(value: string | string[] | undefined): string | undefined {
  const header = Array.isArray(value) ? value[0] : value;
  if (!header) {
    return undefined;
  }
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) {
    return undefined;
  }
  return token;
}
