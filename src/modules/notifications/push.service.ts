import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import { Repository } from 'typeorm';
import { PushDevice } from '../../database/entities';
import { loadFirebaseServiceAccount } from './firebase-account';

@Injectable()
export class PushService implements OnModuleInit {
  private readonly logger = new Logger(PushService.name);
  private ready = false;

  constructor(
    @InjectRepository(PushDevice) private readonly devices: Repository<PushDevice>,
  ) {}

  onModuleInit() {
    const account = loadFirebaseServiceAccount();
    if (!account) {
      this.logger.warn('Firebase service account file was not found');
      return;
    }
    try {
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
      const failure = error as { code?: string; errorInfo?: { code?: string }; message?: string };
      const code = String(failure?.code || failure?.errorInfo?.code || '').toLowerCase();
      const message = String(failure?.message || '').toUpperCase();
      const staleToken =
        code.includes('registration-token-not-registered') ||
        code.includes('invalid-registration-token') ||
        code.includes('invalid-argument') ||
        message.includes('UNREGISTERED') ||
        message.includes('INVALID_ARGUMENT');
      if (staleToken) {
        await this.devices.delete({ token: input.token });
      }
      return false;
    }
  }
}
