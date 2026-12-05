import {
  Controller,
  Post,
  UseInterceptors,
  UploadedFile,
  BadRequestException,
  UploadedFiles,
  UseGuards,
} from '@nestjs/common';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import {
  ApiTags,
  ApiOperation,
  ApiConsumes,
  ApiBody,
  ApiBearerAuth,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { UploadService } from './upload.service';
import { uploadDestination } from './upload.config';

export const ALLOWED_IMAGE_EXTENSIONS: Readonly<Record<string, string>> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

const multerOptions = {
  storage: diskStorage({
    // Cùng thư mục với static assets trong main.ts (xem upload.config.ts).
    destination: uploadDestination,
    filename: (req, file, callback) => {
      const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
      const ext = ALLOWED_IMAGE_EXTENSIONS[file.mimetype];
      callback(null, `img-${uniqueSuffix}${ext}`);
    },
  }),
  limits: {
    fileSize: 5 * 1024 * 1024,
  },
  fileFilter: (req, file, callback) => {
    // hasOwnProperty (không dùng `in`): mimetype "constructor"/"toString" không được lọt qua.
    if (
      !Object.prototype.hasOwnProperty.call(
        ALLOWED_IMAGE_EXTENSIONS,
        file.mimetype,
      )
    ) {
      return callback(
        new BadRequestException(
          'Chỉ cho phép upload các định dạng ảnh: jpg, jpeg, png, webp !',
        ),
        false,
      );
    }
    callback(null, true);
  },
};

@ApiTags('Upload')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard)
@Controller('upload')
export class UploadController {
  constructor(private readonly uploadService: UploadService) {}

  @Post('single')
  @ApiOperation({
    summary: 'Upload một file ảnh (dùng cho avatar, logo shop, ảnh sản phẩm)',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: {
          type: 'string',
          format: 'binary',
        },
      },
    },
  })
  @UseInterceptors(FileInterceptor('file', multerOptions))
  uploadSingle(@UploadedFile() file: Express.Multer.File) {
    return this.uploadService.uploadSingleFile(file);
  }

  @Post('multiple')
  @ApiOperation({
    summary:
      'Upload nhiều file ảnh cùng lúc (dùng cho bộ sưu tập ảnh sản phẩm)',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        files: {
          type: 'array',
          items: { type: 'string', format: 'binary' },
        },
      },
    },
  })
  @UseInterceptors(FilesInterceptor('files', 10, multerOptions))
  uploadMultiple(@UploadedFiles() files: Express.Multer.File[]) {
    return this.uploadService.uploadMultipleFiles(files);
  }
}
