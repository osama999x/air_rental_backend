import {
  BadRequestException,
  Injectable,
  NotFoundException,
  StreamableFile,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { promises as fs } from 'fs';
import { dirname, resolve } from 'path';
import { fullFileStream } from '../../common/utils/file-stream';
import { fitImage } from '../../common/utils/image-fit';
import { apiPublicOrigin } from '../../common/utils/public-origin';
import { randomToken, safeEqual, sha256, signPayload } from '../../common/utils/tokens.util';
import { assertAllowedUpload, readEncodedFile, storedFileName } from '../../common/utils/files.util';

@Injectable()
export class StorageService {
  private readonly root: string;

  constructor(private readonly config: ConfigService) {
    this.root = resolve(process.cwd(), this.config.get<string>('STORAGE_DIR') || 'storage/private');
  }

  async save(buffer: Buffer, originalName: string): Promise<string> {
    const key = `${new Date().getUTCFullYear()}/${randomToken(16)}-${storedFileName(originalName)}`;
    const full = this.resolve(key);
    await fs.mkdir(dirname(full), { recursive: true });
    await fs.writeFile(full, buffer);
    return key;
  }

  async keep(options: {
    file?: Express.Multer.File;
    data?: string;
    fileName?: string;
    required?: boolean;
    maxBytes?: number;
    allowed?: Set<string>;
  }): Promise<{ storageKey: string; mimeType: string; originalName: string; size: number } | null> {
    let buffer: Buffer | undefined;
    let mimeType = '';
    let originalName = '';
    if (options.file?.buffer?.length) {
      buffer = options.file.buffer;
      mimeType = options.file.mimetype;
      originalName = storedFileName(options.file.originalname || options.fileName, mimeType);
    } else if (options.data?.trim()) {
      try {
        const decoded = readEncodedFile(options.data, options.fileName);
        buffer = decoded.buffer;
        mimeType = decoded.mimeType;
        originalName = decoded.originalName;
      } catch (error) {
        throw new BadRequestException(error instanceof Error ? error.message : 'The file data is not valid base64');
      }
    }
    if (!buffer) {
      if (options.required === false) return null;
      throw new BadRequestException('Choose a file');
    }
    try {
      if (options.allowed) {
        if (!options.allowed.has(mimeType)) throw new Error(`Unsupported file type: ${mimeType}`);
        const limit = options.maxBytes ?? uploadLimitBytes(this.config);
        if (buffer.length <= 0 || buffer.length > limit) throw new Error('File size is outside the allowed limit');
      } else {
        assertAllowedUpload(mimeType, buffer.length, options.maxBytes ?? uploadLimitBytes(this.config));
      }
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : 'Unsupported file type');
    }
    const sniffed = sniffMime(buffer, mimeType);
    return {
      storageKey: await this.save(buffer, originalName),
      mimeType: sniffed,
      originalName: originalName.slice(0, 160),
      size: buffer.length,
    };
  }

  async exists(key: string): Promise<boolean> {
    return (await this.stat(key)) !== null;
  }

  async stat(key: string): Promise<{ size: number } | null> {
    try {
      const info = await fs.stat(this.resolve(key));
      return info.isFile() ? { size: info.size } : null;
    } catch {
      return null;
    }
  }

  async remove(key: string): Promise<void> {
    await fs.rm(this.resolve(key), { force: true });
  }

  publicUrl(downloadPath: string): string {
    const configured = this.config.get<string>('APP_PUBLIC_URL') || process.env.APP_PUBLIC_URL;
    const port = Number(this.config.get('PORT')) || 3009;
    const origin = apiPublicOrigin(configured, port);
    return `${origin}/api/v1/${downloadPath.replace(/^\//, '')}`;
  }

  signedPublicUrl(downloadPath: string, resource: string, ttlSeconds = 6 * 60 * 60): string {
    const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
    const sig = signPayload(`${resource}:${exp}`, this.signingSecret());
    return `${this.publicUrl(downloadPath)}?exp=${exp}&sig=${sig}`;
  }

  verifySigned(resource: string, exp: string, sig: string): boolean {
    const expiry = Number(exp);
    if (!exp || !sig || !Number.isFinite(expiry) || expiry < Math.floor(Date.now() / 1000)) return false;
    const expected = signPayload(`${resource}:${expiry}`, this.signingSecret());
    return safeEqual(expected, sig);
  }

  private signingSecret() {
    return this.config.get<string>('JWT_SECRET') || 'development-only-access-secret';
  }

  async read(key: string): Promise<Buffer | null> {
    try {
      const bytes = await fs.readFile(this.resolve(key));
      return bytes.length ? bytes : null;
    } catch {
      return null;
    }
  }

  async deliver(key: string, mimeType: string, filename: string, inline: boolean) {
    const bytes = await this.read(key);
    if (!bytes) throw new NotFoundException('File was not found');
    const type = sniffMime(bytes, mimeType);
    const safe = storedFileName(filename, type);
    return new StreamableFile(fullFileStream(bytes), {
      type: type || 'application/octet-stream',
      disposition: `${inline ? 'inline' : 'attachment'}; filename="${safe}"`,
      length: bytes.length,
    });
  }

  async deliverFitted(key: string, maxEdge = 256) {
    const cacheKey = `cache/fit-${maxEdge}/${sha256(key)}.jpg`;
    let bytes = await this.read(cacheKey);
    if (!bytes) {
      const original = await this.read(key);
      if (!original) throw new NotFoundException('File was not found');
      try {
        bytes = await fitImage(original, maxEdge);
      } catch {
        bytes = original;
      }
      if (bytes !== original) {
        try {
          const full = this.resolve(cacheKey);
          await fs.mkdir(dirname(full), { recursive: true });
          await fs.writeFile(full, bytes);
        } catch {
          // The resized bytes are still returned when the cache cannot be written.
        }
      }
    }
    return new StreamableFile(fullFileStream(bytes), {
      type: 'image/jpeg',
      disposition: 'inline; filename="avatar.jpg"',
      length: bytes.length,
    });
  }

  resolve(key: string): string {
    const full = resolve(this.root, key);
    if (!full.startsWith(this.root)) {
      throw new Error('Invalid storage key');
    }
    return full;
  }

  status() {
    const driver = this.config.get<string>('STORAGE_DRIVER') || 'local';
    const configured = driver === 's3'
      ? Boolean(this.config.get('S3_BUCKET') && this.config.get('S3_ACCESS_KEY_ID'))
      : true;
    return {
      driver,
      configured,
      note: configured && driver === 'local'
        ? 'Files are stored on the application server. Configure S3 for production object storage.'
        : configured
          ? 'S3 credentials are present. The local adapter is still the active writer until an S3 client is enabled.'
          : 'Object storage credentials are missing.',
    };
  }
}

export function uploadLimitBytes(config: ConfigService): number {
  return (Number(config.get('UPLOAD_MAX_MB')) || 10) * 1024 * 1024;
}

function sniffMime(buffer: Buffer, mimeType: string): string {
  if (mimeType && mimeType !== 'application/octet-stream') return mimeType;
  if (buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8) return 'image/jpeg';
  if (buffer.length > 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buffer.length > 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buffer.length > 4 && buffer.subarray(0, 4).toString('ascii') === '%PDF') return 'application/pdf';
  return mimeType || 'application/octet-stream';
}
