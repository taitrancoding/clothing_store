import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AUTH_CONFIG, AuthConfig } from '../auth.config';

/** Tên header viết thường, đúng dạng Node.js lưu trong request.headers. */
export const CSRF_CLIENT_HEADER = 'x-shoppi-client';
export const CSRF_CLIENT_VALUE = 'web';
export const CSRF_REJECTED_CODE = 'CSRF_REJECTED';

export const CSRF_REQUIRE_JSON_KEY = 'csrf:requireJsonBody';

type HeaderValue = string | string[] | undefined;

interface CsrfCheckedRequest {
  method?: string;
  headers: Record<string, HeaderValue>;
}

@Injectable()
export class CsrfGuard implements CanActivate {
  constructor(
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
    private readonly reflector: Reflector,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<CsrfCheckedRequest>();
    const requireJsonBody =
      this.reflector.getAllAndOverride<boolean | undefined>(
        CSRF_REQUIRE_JSON_KEY,
        [context.getHandler(), context.getClass()],
      ) === true;

    if (
      !passesCsrfChecks(request, this.config.allowedOrigins, requireJsonBody)
    ) {
      throw new ForbiddenException({
        statusCode: 403,
        code: CSRF_REJECTED_CODE,
        message: 'Request rejected',
        error: 'Forbidden',
      });
    }
    return true;
  }
}

/** Hàm thuần để kiểm tra năm bước; tách riêng cho dễ đọc và dễ test. */
export function passesCsrfChecks(
  request: CsrfCheckedRequest,
  allowedOrigins: readonly string[],
  requireJsonBody: boolean,
): boolean {
  // Bước 1
  if (request.method !== 'POST') {
    return false;
  }

  const fetchSite = request.headers['sec-fetch-site'];
  if (fetchSite !== undefined && fetchSite !== 'same-origin') {
    return false;
  }

  // So chuỗi tuyệt đối với danh sách cấu hình
  const origin = request.headers['origin'];
  if (typeof origin !== 'string' || !allowedOrigins.includes(origin)) {
    return false;
  }

  // Bước 4
  if (request.headers[CSRF_CLIENT_HEADER] !== CSRF_CLIENT_VALUE) {
    return false;
  }

  // Chặn form (x-www-form-urlencoded, multipart) và text/plain,
  // là các kiểu mà trang lạ gửi được mà không cần preflight.
  if (requireJsonBody) {
    const contentType = request.headers['content-type'];
    if (typeof contentType !== 'string') {
      return false;
    }
    const mediaType = contentType.split(';')[0].trim().toLowerCase();
    if (mediaType !== 'application/json') {
      return false;
    }
  }

  return true;
}
