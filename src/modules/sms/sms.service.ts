import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class SmsService {
  private readonly logger = new Logger(SmsService.name);

  constructor(private readonly config: ConfigService) {}

  configured(): boolean {
    const provider = this.provider();
    if (provider === 'twilio') {
      return Boolean(this.accountSid() && this.authToken() && this.from());
    }
    if (provider === 'http') {
      return Boolean(this.config.get<string>('SMS_API_URL') && this.config.get<string>('SMS_API_KEY'));
    }
    return false;
  }

  async send(to: string, text: string) {
    if (!this.configured()) {
      return { delivered: false, reason: 'SMS_NOT_CONFIGURED' };
    }
    try {
      if (this.provider() === 'twilio') return await this.sendTwilio(to, text);
      return await this.sendHttp(to, text);
    } catch (error) {
      this.logger.warn(`SMS delivery failed: ${error instanceof Error ? error.message : 'unknown error'}`);
      return { delivered: false, reason: 'SMS_DELIVERY_FAILED' };
    }
  }

  private async sendTwilio(to: string, text: string) {
    const sid = this.accountSid();
    const token = this.authToken();
    const body = new URLSearchParams({ To: to, From: this.from(), Body: text });
    const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body,
    });
    if (!response.ok) {
      this.logger.warn(`SMS delivery failed: Twilio HTTP ${response.status}`);
      return { delivered: false, reason: 'SMS_DELIVERY_FAILED' };
    }
    return { delivered: true, reason: null };
  }

  private async sendHttp(to: string, text: string) {
    const template = String(this.config.get<string>('SMS_API_URL') || '');
    const method = String(this.config.get<string>('SMS_API_METHOD') || 'POST').toUpperCase();
    const apiKey = String(this.config.get<string>('SMS_API_KEY') || '');
    const from = this.from();
    const fill = (value: string) =>
      value
        .replaceAll('{to}', encodeURIComponent(to))
        .replaceAll('{message}', encodeURIComponent(text))
        .replaceAll('{apiKey}', encodeURIComponent(apiKey))
        .replaceAll('{from}', encodeURIComponent(from));
    const url = fill(template);
    const headers: Record<string, string> = {};
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    let body: string | undefined;
    if (method !== 'GET') {
      const rawBody = this.config.get<string>('SMS_API_BODY');
      if (rawBody) {
        headers['Content-Type'] = 'application/json';
        body = rawBody
          .replaceAll('{to}', to)
          .replaceAll('{message}', text)
          .replaceAll('{apiKey}', apiKey)
          .replaceAll('{from}', from);
      } else {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify({ to, message: text, from, apiKey });
      }
    }
    const response = await fetch(url, { method, headers, body });
    if (!response.ok) {
      this.logger.warn(`SMS delivery failed: gateway HTTP ${response.status}`);
      return { delivered: false, reason: 'SMS_DELIVERY_FAILED' };
    }
    return { delivered: true, reason: null };
  }

  private provider() {
    return String(this.config.get<string>('SMS_PROVIDER') || '')
      .trim()
      .toLowerCase();
  }

  private accountSid() {
    return String(this.config.get<string>('SMS_ACCOUNT_SID') || '').trim();
  }

  private authToken() {
    return String(this.config.get<string>('SMS_AUTH_TOKEN') || this.config.get<string>('SMS_API_KEY') || '').trim();
  }

  private from() {
    return String(this.config.get<string>('SMS_FROM') || '').trim();
  }
}
