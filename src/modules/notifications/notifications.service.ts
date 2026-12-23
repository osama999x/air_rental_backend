import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  ChatThread,
  Notification,
  NotificationDelivery,
  NotificationPreference,
  Property,
  PushDevice,
  RentObligation,
  Tenancy,
  User,
} from '../../database/entities';
import { TenancyStatus } from '../../common/enums';
import { JobsService } from '../jobs/jobs.service';
import { MailService } from './mail.service';
import { buildDedupeKey, shouldCreateNotification } from './notification.rules';
import { IsNull } from 'typeorm';
import { ChatPresence } from './chat.presence';
import { PushService } from './push.service';
import { pushCopy } from './push.copy';

@Injectable()
export class NotificationsService implements OnModuleInit {
  constructor(
    @InjectRepository(Notification) private readonly notifications: Repository<Notification>,
    @InjectRepository(NotificationPreference)
    private readonly preferences: Repository<NotificationPreference>,
    @InjectRepository(NotificationDelivery)
    private readonly deliveries: Repository<NotificationDelivery>,
    @InjectRepository(PushDevice) private readonly pushDevices: Repository<PushDevice>,
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(ChatThread) private readonly threads: Repository<ChatThread>,
    @InjectRepository(Tenancy) private readonly tenancies: Repository<Tenancy>,
    @InjectRepository(Property) private readonly properties: Repository<Property>,
    @InjectRepository(RentObligation) private readonly obligations: Repository<RentObligation>,
    private readonly jobs: JobsService,
    private readonly mail: MailService,
    private readonly push: PushService,
    private readonly presence: ChatPresence,
  ) {}

  onModuleInit() {
    this.jobs.register('notification.dispatch', async (payload) => {
      await this.dispatch(String(payload.notificationId || ''));
    });
  }

  async notify(input: {
    userId: string;
    type: string;
    title: string;
    body: string;
    data?: Record<string, string>;
    dedupeParts?: Array<string | number>;
    email?: string | null;
  }) {
    const dedupeKey = input.dedupeParts
      ? buildDedupeKey(input.type, input.dedupeParts)
      : null;
    if (dedupeKey) {
      const existing = await this.notifications.findOne({
        where: { userId: input.userId, dedupeKey },
      });
      if (!shouldCreateNotification(Boolean(existing))) return existing;
    }
    try {
      const saved = await this.notifications.save(
        this.notifications.create({
          userId: input.userId,
          type: input.type,
          title: input.title,
          body: input.body,
          data: input.data || null,
          dedupeKey,
        }),
      );
      await this.jobs.enqueue(
        'notification.dispatch',
        { notificationId: saved.id },
        { dedupeKey: `dispatch:${saved.id}` },
      );
      return saved;
    } catch (error) {
      if (dedupeKey && (error?.code === 'ER_DUP_ENTRY' || error?.code === '23505')) {
        return this.notifications.findOne({ where: { userId: input.userId, dedupeKey } });
      }
      throw error;
    }
  }

  async dispatch(notificationId: string) {
    const notification = await this.notifications.findOne({ where: { id: notificationId } });
    if (!notification) return;
    const preference = await this.preferences.findOne({ where: { userId: notification.userId } });
    await this.markChannel(notification.id, 'IN_APP', 'DELIVERED', null);
    if (preference && !preference.emailEnabled) {
      await this.markChannel(notification.id, 'EMAIL', 'SKIPPED', 'disabled');
    } else if (!this.mail.configured()) {
      await this.markChannel(notification.id, 'EMAIL', 'SKIPPED', 'EMAIL_NOT_CONFIGURED');
    }
    if (preference && !preference.pushEnabled) {
      await this.markChannel(notification.id, 'PUSH', 'SKIPPED', 'disabled');
      return;
    }
    if (await this.pushBlocked(notification)) {
      await this.markChannel(notification.id, 'PUSH', 'SKIPPED', 'inactive');
      return;
    }
    const stored = notification.data || {};
    if (notification.type === 'chat.message' && stored.chatId && this.presence.inRoom(stored.chatId, notification.userId)) {
      await this.markChannel(notification.id, 'PUSH', 'SKIPPED', 'in_chat');
      return;
    }
    const devices = await this.pushDevices.find({ where: { userId: notification.userId } });
    if (!devices.length) {
      await this.markChannel(notification.id, 'PUSH', 'SKIPPED', 'PUSH_NOT_CONFIGURED');
      return;
    }
    if (!this.push.configured()) {
      await this.markChannel(notification.id, 'PUSH', 'SKIPPED', 'PUSH_PROVIDER_NOT_CONFIGURED');
      return;
    }
    const user = await this.users.findOne({ where: { id: notification.userId } });
    const copy = pushCopy(user?.preferredLanguage, notification.type, notification.title, notification.body);
    const data: Record<string, string> = { type: notification.type, notificationId: notification.id };
    if (stored.chatId) data.chatId = String(stored.chatId);
    if (stored.messageId) data.messageId = String(stored.messageId);
    if (stored.rentRecordId) data.rentRecordId = String(stored.rentRecordId);
    const collapseKey = notification.type === 'chat.message' && stored.chatId ? String(stored.chatId) : undefined;
    let sent = 0;
    for (const device of devices) {
      const ok = await this.push.send({
        token: device.token,
        title: copy.title,
        body: copy.body,
        data,
        collapseKey,
      });
      if (ok) sent += 1;
    }
    await this.markChannel(notification.id, 'PUSH', sent ? 'DELIVERED' : 'FAILED', sent ? String(sent) : 'FCM_SEND_FAILED');
  }

  private async pushBlocked(notification: Notification) {
    const stored = notification.data || {};
    let tenancyId = stored.tenancyId ? String(stored.tenancyId) : '';
    let propertyId = stored.propertyId ? String(stored.propertyId) : '';
    if (!tenancyId && stored.chatId) {
      const thread = await this.threads.findOne({ where: { id: String(stored.chatId) } });
      tenancyId = thread?.tenancyId || '';
    }
    if (!tenancyId && stored.rentRecordId) {
      const row = await this.obligations.findOne({ where: { id: String(stored.rentRecordId) } });
      tenancyId = row?.tenancyId || '';
      propertyId = propertyId || row?.propertyId || '';
    }
    if (tenancyId) {
      const tenancy = await this.tenancies.findOne({ where: { id: tenancyId } });
      if (tenancy && (tenancy.status === TenancyStatus.TERMINATED || tenancy.status === TenancyStatus.COMPLETED)) return true;
      propertyId = propertyId || tenancy?.propertyId || '';
    }
    if (!propertyId) return false;
    const property = await this.properties.findOne({ where: { id: propertyId } });
    return Boolean(property?.archivedAt);
  }

  async list(userId: string, page: number, pageSize: number) {
    const [items, total] = await this.notifications.findAndCount({
      where: { userId },
      order: { createdAt: 'DESC' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return { items, total, page, pageSize, pageCount: Math.max(1, Math.ceil(total / pageSize)) };
  }

  async unreadCount(userId: string) {
    return this.notifications.count({ where: { userId, readAt: IsNull() } });
  }

  async markRead(userId: string, id: string) {
    await this.notifications.update({ id, userId }, { readAt: new Date() });
    return { id, read: true };
  }

  async preferencesFor(userId: string) {
    return this.preferences.findOne({ where: { userId } });
  }

  async getPreferences(userId: string) {
    const existing = await this.preferencesFor(userId);
    if (existing) return existing;
    return {
      userId,
      emailEnabled: true,
      pushEnabled: true,
      smsEnabled: false,
      inAppEnabled: true,
      locale: 'en',
      rentReminderDays: 3,
      billReminderDays: 3,
      autoRemind: true,
    };
  }

  async reminderSettings(userId: string) {
    const existing = await this.preferences.findOne({ where: { userId } });
    const stored = existing?.rentReminderSettings;
    if (stored?.daysBefore && stored.channels) return stored;
    return {
      daysBefore: [3, 1],
      onDueDate: true,
      daysAfter: [1, 3, 7],
      channels: { email: existing?.emailEnabled !== false, push: false },
    };
  }

  async updateReminderSettings(userId: string, patch: {
    daysBefore?: number[];
    onDueDate?: boolean;
    daysAfter?: number[];
    channels?: { email?: boolean; push?: boolean };
  }) {
    const current = await this.reminderSettings(userId);
    const next = {
      daysBefore: patch.daysBefore ?? current.daysBefore,
      onDueDate: patch.onDueDate ?? current.onDueDate,
      daysAfter: patch.daysAfter ?? current.daysAfter,
      channels: {
        email: patch.channels?.email ?? current.channels.email,
        push: patch.channels?.push ?? current.channels.push,
      },
    };
    const existing = await this.preferences.findOne({ where: { userId } });
    if (!existing) {
      await this.preferences.save(this.preferences.create({
        userId,
        rentReminderSettings: next,
        rentReminderDays: next.daysBefore[0] ?? 3,
        emailEnabled: next.channels.email,
      }));
    } else {
      existing.rentReminderSettings = next;
      existing.rentReminderDays = next.daysBefore[0] ?? existing.rentReminderDays;
      existing.emailEnabled = next.channels.email;
      await this.preferences.save(existing);
    }
    return next;
  }

  async updatePreferences(userId: string, patch: Partial<NotificationPreference>) {
    const existing = await this.preferences.findOne({ where: { userId } });
    if (!existing) {
      return this.preferences.save(this.preferences.create({ userId, ...patch }));
    }
    Object.assign(existing, patch);
    return this.preferences.save(existing);
  }

  private async markChannel(
    notificationId: string,
    channel: string,
    status: string,
    providerReference: string | null,
  ) {
    const existing = await this.deliveries.findOne({ where: { notificationId, channel } });
    if (existing) return existing;
    try {
      return await this.deliveries.save(
        this.deliveries.create({
          notificationId,
          channel,
          status,
          providerReference,
          attempts: 1,
        }),
      );
    } catch (error) {
      if (error?.code === 'ER_DUP_ENTRY' || error?.code === '23505') return existing;
      throw error;
    }
  }
}
