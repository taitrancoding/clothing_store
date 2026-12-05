import { mkdirSync } from 'fs';
import { mkdir } from 'fs/promises';
import { resolve } from 'path';
import type { NestExpressApplication } from '@nestjs/platform-express';

export const UPLOADS_URL_PREFIX = '/uploads/';

export const DEFAULT_UPLOAD_DIR = 'uploads';

type Env = Record<string, string | undefined>;

export function resolveUploadDir(
  env: Env = process.env,
  cwd: string = process.cwd(),
): string {
  const configured = env.UPLOAD_DIR?.trim();
  return resolve(cwd, configured ? configured : DEFAULT_UPLOAD_DIR);
}

export function uploadDestination(
  _req: unknown,
  _file: unknown,
  callback: (error: Error | null, destination: string) => void,
): void {
  const dir = resolveUploadDir();
  mkdir(dir, { recursive: true }).then(
    () => callback(null, dir),
    (error: Error) => callback(error, dir),
  );
}

/**
 * Phục vụ file upload tại `UPLOADS_URL_PREFIX` từ đúng thư mục Multer ghi vào.
 * Trả về đường dẫn tuyệt đối đã dùng (để log hoặc kiểm tra).
 */
export function serveUploads(
  app: NestExpressApplication,
  uploadDir: string = resolveUploadDir(),
): string {
  mkdirSync(uploadDir, { recursive: true });
  app.useStaticAssets(uploadDir, { prefix: UPLOADS_URL_PREFIX });
  return uploadDir;
}
