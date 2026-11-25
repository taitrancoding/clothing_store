import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ROLES_KEY, Role } from '../decorators/roles.decorator';
import { Actor } from '../../users/identity/actor';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<Role[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (!requiredRoles) {
      return true;
    }

    const { actor } = context
      .switchToHttp()
      .getRequest<{ actor?: Partial<Actor> }>();

    // Tài khoản có thể có nhiều role; chỉ cần một role nằm trong danh sách được phép.
    const ownedRoles = new Set<string>(
      Array.isArray(actor?.roles) ? actor.roles : [],
    );
    const hasRole = requiredRoles.some((role) => ownedRoles.has(role));
    if (!hasRole) {
      throw new ForbiddenException(
        'Bạn không có quyền thực hiện hành động này.',
      );
    }

    return true;
  }
}
