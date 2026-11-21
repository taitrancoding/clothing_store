export type AppEnvironment = 'development' | 'test' | 'production';
export type CookieSameSite = 'lax' | 'strict';

export interface AuthCookieConfig {
  name: string;
  path: string;
  secure: boolean;
  sameSite: CookieSameSite;
}

export interface AuthSessionConfig {
  maxAgeUserSeconds: number;
  maxAgePrivilegedSeconds: number;
  maxActive: number;
  refreshReuseGraceSeconds: number;
}

export interface AuthConfig {
  environment: AppEnvironment;
  allowedOrigins: readonly string[];
  cookie: AuthCookieConfig;
  session: AuthSessionConfig;
}

/** Token để tiêm AuthConfig qua DI của NestJS */
export const AUTH_CONFIG = Symbol('AUTH_CONFIG');

const ENVIRONMENTS: readonly AppEnvironment[] = [
  'development',
  'test',
  'production',
];

const DEFAULT_SESSION_MAX_AGE_USER_SECONDS = 30 * 24 * 60 * 60;
const DEFAULT_SESSION_MAX_AGE_PRIVILEGED_SECONDS = 7 * 24 * 60 * 60;
const DEFAULT_SESSION_MAX_ACTIVE = 10;
const MAX_SESSION_AGE_SECONDS = 10 * 365 * 24 * 60 * 60;
const MAX_SESSION_ACTIVE_LIMIT = 1000;
const DEFAULT_REFRESH_REUSE_GRACE_SECONDS = 10;
const MAX_REFRESH_REUSE_GRACE_SECONDS = 300;

const DEV_DEFAULT_ORIGIN = 'http://localhost:5173';
const DEV_COOKIE_NAME = 'shoppi_rt_dev';
const PROD_COOKIE_NAME = '__Secure-shoppi_rt';
const DEV_COOKIE_PATH = '/api/auth';

type Env = Record<string, string | undefined>;

/**
 * Đọc và kiểm tra cấu hình. Ném Error với thông báo nêu rõ BIẾN nào sai;
 * thông báo không bao giờ chứa giá trị của secret.
 */
export function loadAuthConfig(env: Env = process.env): AuthConfig {
  const environment = readEnvironment(env);
  const isProduction = environment === 'production';

  return {
    environment,
    allowedOrigins: readAllowedOrigins(env, isProduction),
    cookie: {
      name: readCookieName(env, isProduction),
      path: readCookiePath(env, isProduction),
      secure: readCookieSecure(env, isProduction),
      sameSite: readCookieSameSite(env),
    },
    session: {
      maxAgeUserSeconds: readPositiveInt(
        env,
        'AUTH_SESSION_MAX_AGE_USER_SECONDS',
        DEFAULT_SESSION_MAX_AGE_USER_SECONDS,
        MAX_SESSION_AGE_SECONDS,
      ),
      maxAgePrivilegedSeconds: readPositiveInt(
        env,
        'AUTH_SESSION_MAX_AGE_PRIVILEGED_SECONDS',
        DEFAULT_SESSION_MAX_AGE_PRIVILEGED_SECONDS,
        MAX_SESSION_AGE_SECONDS,
      ),
      maxActive: readPositiveInt(
        env,
        'AUTH_SESSION_MAX_ACTIVE',
        DEFAULT_SESSION_MAX_ACTIVE,
        MAX_SESSION_ACTIVE_LIMIT,
      ),
      refreshReuseGraceSeconds: readNonNegativeInt(
        env,
        'REFRESH_REUSE_GRACE_SECONDS',
        DEFAULT_REFRESH_REUSE_GRACE_SECONDS,
        MAX_REFRESH_REUSE_GRACE_SECONDS,
      ),
    },
  };
}

function readEnvironment(env: Env): AppEnvironment {
  const value = readOptional(env, 'NODE_ENV');
  if (value === undefined) {
    throw new Error(
      'NODE_ENV chưa được khai báo. Hãy đặt NODE_ENV là development, test hoặc production.',
    );
  }
  const environment = ENVIRONMENTS.find((candidate) => candidate === value);
  if (environment === undefined) {
    throw new Error(
      `NODE_ENV không hợp lệ: "${value}". Chỉ nhận development, test hoặc production.`,
    );
  }
  return environment;
}

function readAllowedOrigins(env: Env, isProduction: boolean): string[] {
  const listed = readOptional(env, 'CORS_ALLOWED_ORIGINS');

  let source: string;
  let candidates: string[];
  if (listed !== undefined) {
    source = 'CORS_ALLOWED_ORIGINS';
    candidates = listed.split(',').map((item) => item.trim());
  } else if (isProduction) {
    // Production không được rơi về origin của máy cá nhân.
    throw new Error(
      'CORS_ALLOWED_ORIGINS là bắt buộc khi NODE_ENV=production.',
    );
  } else {
    const frontendUrl = readOptional(env, 'FRONTEND_URL');
    source = frontendUrl !== undefined ? 'FRONTEND_URL' : 'mặc định dev';
    candidates = [frontendUrl ?? DEV_DEFAULT_ORIGIN];
  }

  const origins: string[] = [];
  for (const candidate of candidates) {
    const origin = parseOrigin(candidate, source, isProduction);
    if (!origins.includes(origin)) {
      origins.push(origin);
    }
  }
  return origins;
}

/**
 * Một origin hợp lệ là đúng "scheme://host[:port]" và không gì thêm.
 * So khớp Origin ở CsrfGuard là so chuỗi tuyệt đối, nên giá trị cấu hình
 * phải ở đúng dạng mà trình duyệt gửi lên.
 */
function parseOrigin(
  value: string,
  source: string,
  isProduction: boolean,
): string {
  if (value === '' || value === '*' || value === 'null') {
    throw new Error(
      `${source}: "${value}" không phải là một origin hợp lệ. Không chấp nhận giá trị rỗng, "*" hoặc "null".`,
    );
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${source}: "${value}" không phải là một origin hợp lệ.`);
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${source}: origin "${value}" phải dùng http hoặc https.`);
  }
  // url.origin bỏ đường dẫn, query, thông tin đăng nhập và chuẩn hóa chữ hoa.
  // Bắt buộc người cấu hình viết đúng dạng đó để không ai hiểu nhầm.
  if (url.origin !== value) {
    throw new Error(
      `${source}: "${value}" phải ở dạng origin thuần, ví dụ "${url.origin}" (không có đường dẫn, dấu "/" cuối, query hay thông tin đăng nhập).`,
    );
  }
  if (isProduction && url.protocol !== 'https:') {
    throw new Error(
      `${source}: origin "${value}" phải dùng https khi NODE_ENV=production.`,
    );
  }
  return url.origin;
}

function readCookieName(env: Env, isProduction: boolean): string {
  const name =
    readOptional(env, 'AUTH_COOKIE_NAME') ??
    (isProduction ? PROD_COOKIE_NAME : DEV_COOKIE_NAME);

  if (!/^[A-Za-z0-9_-]+$/.test(name)) {
    throw new Error(
      'AUTH_COOKIE_NAME chỉ được chứa chữ cái, chữ số, "_" và "-".',
    );
  }
  return name;
}

function readCookiePath(env: Env, isProduction: boolean): string {
  const configured = readOptional(env, 'AUTH_COOKIE_PATH');
  if (configured === undefined) {
    if (isProduction) {
      // Sai Path thì trình duyệt không gửi cookie và lệnh xóa cookie vô tác
      // dụng; đường dẫn công khai sau proxy chỉ người triển khai mới biết.
      throw new Error('AUTH_COOKIE_PATH là bắt buộc khi NODE_ENV=production.');
    }
    return DEV_COOKIE_PATH;
  }
  if (!/^\/[A-Za-z0-9/_.~-]*$/.test(configured)) {
    throw new Error(
      'AUTH_COOKIE_PATH phải bắt đầu bằng "/" và chỉ chứa ký tự của đường dẫn URL.',
    );
  }
  return configured;
}

function readCookieSecure(env: Env, isProduction: boolean): boolean {
  const configured = readOptional(env, 'AUTH_COOKIE_SECURE');
  if (configured === undefined) {
    return isProduction;
  }
  if (configured !== 'true' && configured !== 'false') {
    throw new Error('AUTH_COOKIE_SECURE chỉ nhận "true" hoặc "false".');
  }
  const secure = configured === 'true';
  if (isProduction && !secure) {
    throw new Error(
      'AUTH_COOKIE_SECURE phải là "true" khi NODE_ENV=production.',
    );
  }
  return secure;
}

function readCookieSameSite(env: Env): CookieSameSite {
  const configured = readOptional(env, 'AUTH_COOKIE_SAMESITE') ?? 'lax';
  // "none" bị cấm ở mọi môi trường: nó cho phép gửi cookie từ trang khác.
  if (configured !== 'lax' && configured !== 'strict') {
    throw new Error('AUTH_COOKIE_SAMESITE chỉ nhận "lax" hoặc "strict".');
  }
  return configured;
}

/**
 * Số nguyên dương viết thuần chữ số. Không nhận "0", số âm, số thực, ký hiệu
 * khoa học hay chuỗi có chữ: giá trị sai thì ứng dụng từ chối khởi động thay vì
 * lặng lẽ rơi về mặc định.
 */
function readPositiveInt(
  env: Env,
  name: string,
  defaultValue: number,
  max: number,
): number {
  const configured = readOptional(env, name);
  if (configured === undefined) {
    return defaultValue;
  }
  if (!/^[1-9][0-9]*$/.test(configured)) {
    throw new Error(
      `${name} phải là số nguyên dương (nhận được "${configured}").`,
    );
  }
  const value = Number(configured);
  if (!Number.isSafeInteger(value) || value > max) {
    throw new Error(`${name} phải nhỏ hơn hoặc bằng ${max}.`);
  }
  return value;
}

function readNonNegativeInt(
  env: Env,
  name: string,
  defaultValue: number,
  max: number,
): number {
  const raw = env[name];
  if (raw === undefined) {
    return defaultValue;
  }
  const configured = raw.trim();
  if (!/^(0|[1-9][0-9]*)$/.test(configured)) {
    throw new Error(
      `${name} phải là số nguyên từ 0 đến ${max}, viết thuần chữ số (nhận được "${configured}").`,
    );
  }
  const value = Number(configured);
  if (!Number.isSafeInteger(value) || value > max) {
    throw new Error(`${name} phải là số nguyên từ 0 đến ${max}.`);
  }
  return value;
}

/** Giá trị đã cắt khoảng trắng; chuỗi rỗng được coi như không khai báo. */
function readOptional(env: Env, name: string): string | undefined {
  const value = env[name]?.trim();
  return value === undefined || value === '' ? undefined : value;
}
