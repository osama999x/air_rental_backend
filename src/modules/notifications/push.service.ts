import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { existsSync, readFileSync } from 'fs';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import { Repository } from 'typeorm';
import { PushDevice } from '../../database/entities';

@Injectable()
export class PushService implements OnModuleInit {
  private readonly logger = new Logger(PushService.name);
  private ready = false;

  constructor(
    private readonly config: ConfigService,
    @InjectRepository(PushDevice) private readonly devices: Repository<PushDevice>,
  ) {}

  onModuleInit() {
    const path = this.config.get<string>('FIREBASE_SERVICE_ACCOUNT_PATH') || process.env.FIREBASE_SERVICE_ACCOUNT_PATH;
    if (!path || !existsSync(path)) {
      this.logger.warn('Firebase service account path is not configured');
      return;
    }
    try {
      const account = JSON.parse(readFileSync(path, 'utf8'));
      if (!getApps().length) initializeApp({ credential: cert(account) });
      this.ready = true;
    } catch {
      this.logger.warn('Firebase service account could not be loaded');
    }
  }

  configured() {
    return this.ready;
  }

  async send(input: {
    token: string;
    title: string;
    body: string;
    data: Record<string, string>;
    collapseKey?: string;
  }) {
    if (!this.ready) return false;
    try {
      await getMessaging().send({
        token: input.token,
        notification: { title: input.title, body: input.body },
        data: input.data,
        android: input.collapseKey ? { collapseKey: input.collapseKey } : undefined,
        apns: input.collapseKey ? { headers: { 'apns-collapse-id': input.collapseKey } } : undefined,
      });
      return true;
    } catch (error) {
      const failure = error as { code?: string; errorInfo?: { code?: string } };
      const code = String(failure?.code || failure?.errorInfo?.code || '');
      if (code === 'messaging/registration-token-not-registered') {
        await this.devices.delete({ token: input.token });
      }
      return false;
    }
  }
}
