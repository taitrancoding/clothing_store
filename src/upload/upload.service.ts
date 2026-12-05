import { Injectable, BadRequestException } from '@nestjs/common';
import { UPLOADS_URL_PREFIX } from './upload.config';

@Injectable()
export class UploadService {
  uploadSingleFile(file: Express.Multer.File) {
    if (!file) {
      throw new BadRequestException('Không tìm thấy file tải lên');
    }

    const filePath = `${UPLOADS_URL_PREFIX}${file.filename}`;
    return {
      message: 'Tải lên file thành công',
      data: {
        url: filePath,
        filename: file.filename,
        mimetype: file.mimetype,
        size: file.size,
      },
    };
  }

  uploadMultipleFiles(files: Express.Multer.File[]) {
    if (!files || files.length === 0) {
      throw new BadRequestException('Không tìm tháy danh sách file tải lên');
    }

    const uploadedFiles = files.map((file) => ({
      url: `${UPLOADS_URL_PREFIX}${file.filename}`,
      filename: file.filename,
      mimeType: file.mimetype,
      size: file.size,
    }));

    return {
      message: 'Tải lên nhiều file thành công',
      data: uploadedFiles,
    };
  }
}
