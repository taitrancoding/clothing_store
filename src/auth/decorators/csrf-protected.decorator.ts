import { applyDecorators, SetMetadata, UseGuards } from '@nestjs/common';
import { CSRF_REQUIRE_JSON_KEY, CsrfGuard } from '../guards/csrf.guard';

export interface CsrfProtectedOptions {
  requireJsonBody?: boolean;
}

export function CsrfProtected(options: CsrfProtectedOptions = {}) {
  return applyDecorators(
    SetMetadata(CSRF_REQUIRE_JSON_KEY, options.requireJsonBody === true),
    UseGuards(CsrfGuard),
  );
}
