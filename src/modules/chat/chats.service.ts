import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, LessThan, Repository } from 'typeorm';
import { AssignmentStatus, ParticipantSide, PortalRole, TenancyStatus } from '../../common/enums';
import {
  ChatAttachment,
  ChatMessage,
  ChatParticipant,
  ChatThread,
  ManagerAssignment,
  ManagerAssignmentProperty,
  MessageReadReceipt,
  Property,
  Tenancy,
  User,
} from '../../database/entities';
import { ChatPresence } from '../notifications/chat.presence';
import { NotificationsService } from '../notifications/notifications.service';
import { StorageService } from '../storage/storage.service';

const CHAT_LIMIT = 25 * 1024 * 1024;

const CHAT_TYPES: Record<string, { mime: string; kind: 'IMAGE' | 'VIDEO' | 'FILE' }> = {
  jpg: { mime: 'image/jpeg', kind: 'IMAGE' },
  jpeg: { mime: 'image/jpeg', kind: 'IMAGE' },
  png: { mime: 'image/png', kind: 'IMAGE' },
  webp: { mime: 'image/webp', kind: 'IMAGE' },
  heic: { mime: 'image/heic', kind: 'IMAGE' },
  mp4: { mime: 'video/mp4', kind: 'VIDEO' },
  mov: { mime: 'video/quicktime', kind: 'VIDEO' },
  '3gp': { mime: 'video/3gpp', kind: 'VIDEO' },
  webm: { mime: 'video/webm', kind: 'VIDEO' },
  pdf: { mime: 'application/pdf', kind: 'FILE' },
  doc: { mime: 'application/msword', kind: 'FILE' },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', kind: 'FILE' },
  xls: { mime: 'application/vnd.ms-excel', kind: 'FILE' },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', kind: 'FILE' },
  txt: { mime: 'text/plain', kind: 'FILE' },
};

const CHAT_MIMES = new Set(Object.values(CHAT_TYPES).map((item) => item.mime));
const ENDED = new Set<string>([TenancyStatus.TERMINATED, TenancyStatus.COMPLETED]);

@Injectable()
export class ChatsService {
  constructor(
    @InjectRepository(ChatThread) private readonly threads: Repository<ChatThread>,
    @InjectRepository(ChatParticipant) private readonly participants: Repository<ChatParticipant>,
    @InjectRepository(ChatMessage) private readonly messages: Repository<ChatMessage>,
    @InjectRepository(ChatAttachment) private readonly attachments: Repository<ChatAttachment>,
    @InjectRepository(MessageReadReceipt) private readonly receipts: Repository<MessageReadReceipt>,
    @InjectRepository(Tenancy) private readonly tenancies: Repository<Tenancy>,
    @InjectRepository(Property) private readonly properties: Repository<Property>,
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(ManagerAssignment) private readonly assignments: Repository<ManagerAssignment>,
    @InjectRepository(ManagerAssignmentProperty) private readonly links: Repository<ManagerAssignmentProperty>,
    private readonly notifications: NotificationsService,
    private readonly storage: StorageService,
    private readonly presence: ChatPresence,
  ) {}

  async syncTenancy(tenancyId: string) {
    const tenancy = await this.tenancies.findOne({ where: { id: tenancyId } });
    if (!tenancy?.tenantUserId) return null;
    const open = [TenancyStatus.ACCEPTED, TenancyStatus.ACTIVE, TenancyStatus.TERMINATED, TenancyStatus.COMPLETED];
    if (!open.includes(tenancy.status)) return null;
    let thread = await this.threads.findOne({ where: { tenancyId } });
    if (!thread) thread = await this.threads.save(this.threads.create({ tenancyId }));
    const wanted = new Map<string, string>();
    wanted.set(tenancy.ownerUserId, ParticipantSide.OWNER);
    wanted.set(tenancy.tenantUserId, ParticipantSide.TENANT);
    const links = await this.links.find({ where: { propertyId: tenancy.propertyId } });
    if (links.length) {
      const rows = await this.assignments.find({
        where: { id: In(links.map((link) => link.assignmentId)), status: AssignmentStatus.ACTIVE },
      });
      const now = Date.now();
      for (const assignment of rows) {
        if (!assignment.managerUserId || wanted.has(assignment.managerUserId)) continue;
        if (assignment.endsAt && assignment.endsAt.getTime() <= now) continue;
        wanted.set(assignment.managerUserId, ParticipantSide.MANAGER);
      }
    }
    const existing = await this.participants.find({ where: { threadId: thread.id } });
    for (const [userId, side] of wanted) {
      const row = existing.find((item) => item.userId === userId);
      if (!row) {
        await this.participants.save(this.participants.create({ threadId: thread.id, userId, side }));
        continue;
      }
      if (row.leftAt || row.side !== side) {
        row.leftAt = null;
        row.side = side;
        await this.participants.save(row);
      }
    }
    for (const row of existing) {
      if (row.side === ParticipantSide.MANAGER && !wanted.has(row.userId) && !row.leftAt) {
        row.leftAt = new Date();
        await this.participants.save(row);
      }
    }
    return thread;
  }

  async syncProperties(propertyIds: string[]) {
    const ids = [...new Set(propertyIds.filter(Boolean))];
    if (!ids.length) return;
    const tenancies = await this.tenancies.find({ where: { propertyId: In(ids) } });
    for (const tenancy of tenancies) await this.syncTenancy(tenancy.id);
  }

  async roomIds(userId: string, role: PortalRole) {
    const chats = await this.visible(userId, role);
    return chats.map((chat) => chat.id);
  }

  async list(userId: string, role: PortalRole | null) {
    const items = await this.visible(userId, this.requireRole(role));
    return { items };
  }

  async get(userId: string, role: PortalRole | null, chatId: string) {
    const access = await this.requireChat(userId, this.requireRole(role), chatId);
    return this.presentChat(access.thread, access.tenancy, userId);
  }

  async listMessages(userId: string, role: PortalRole | null, chatId: string, limit = 30, before?: string) {
    const access = await this.requireChat(userId, this.requireRole(role), chatId);
    const take = Math.min(100, Math.max(1, Number(limit) || 30));
    const where: Record<string, unknown> = { threadId: access.thread.id, deletedAt: IsNull() };
    if (before) {
      const cursor = await this.messages.findOne({ where: { id: before, threadId: access.thread.id } });
      if (!cursor) throw new NotFoundException('Message was not found');
      where.createdAt = LessThan(cursor.createdAt);
    }
    const rows = await this.messages.find({
      where: where as any,
      order: { createdAt: 'DESC', id: 'DESC' },
      take: take + 1,
    });
    const hasMore = rows.length > take;
    const page = rows.slice(0, take);
    const items = [];
    for (const row of page) items.push(await this.presentMessage(row));
    return { items, hasMore };
  }

  async send(
    userId: string,
    role: PortalRole | null,
    chatId: string,
    input: { clientId?: string; text?: string; file?: Express.Multer.File },
  ) {
    const access = await this.requireChat(userId, this.requireRole(role), chatId);
    if (ENDED.has(access.tenancy.status)) {
      throw new ForbiddenException('This tenancy has ended. The chat stays readable.');
    }
    const clientId = String(input.clientId || '').trim();
    if (!clientId || clientId.length > 80) throw new BadRequestException('clientId is required');
    const existing = await this.messages.findOne({ where: { threadId: access.thread.id, clientId } });
    if (existing) return this.presentMessage(existing);

    const text = input.text == null ? '' : String(input.text);
    const file = input.file;
    if (!file) {
      if (text.trim().length < 1 || text.length > 4000) {
        throw new BadRequestException('Write a message between 1 and 4000 characters');
      }
    } else if (text.length > 4000) {
      throw new BadRequestException('Write a message between 1 and 4000 characters');
    }

    let stored: { storageKey: string; mimeType: string; originalName: string; size: number } | null = null;
    let kind: 'TEXT' | 'IMAGE' | 'VIDEO' | 'FILE' = 'TEXT';
    if (file) {
      const chosen = this.chatFile(file);
      if (file.size > CHAT_LIMIT || (file.buffer?.length || 0) > CHAT_LIMIT) {
        throw new BadRequestException('The file is larger than 25 MB');
      }
      file.mimetype = chosen.mime;
      stored = await this.storage.keep({ file, required: true, maxBytes: CHAT_LIMIT, allowed: CHAT_MIMES });
      kind = chosen.kind;
    }

    let message: ChatMessage;
    try {
      message = await this.messages.save(this.messages.create({
        threadId: access.thread.id,
        senderUserId: userId,
        body: text.trim() || null,
        clientId,
        messageType: kind,
      }));
    } catch (error) {
      if (error?.code === '23505') {
        const again = await this.messages.findOne({ where: { threadId: access.thread.id, clientId } });
        if (again) return this.presentMessage(again);
      }
      throw error;
    }
    if (stored) {
      await this.attachments.save(this.attachments.create({
        messageId: message.id,
        storageKey: stored.storageKey,
        mimeType: stored.mimeType,
        originalName: stored.originalName,
        sizeBytes: stored.size,
      }));
    }
    const presented = await this.presentMessage(message);
    this.presence.emitMessage(access.thread.id, presented);
    const members = await this.participants.find({ where: { threadId: access.thread.id, leftAt: IsNull() } });
    for (const member of members) {
      if (member.userId === userId) continue;
      await this.notifications.notify({
        userId: member.userId,
        type: 'chat.message',
        title: 'New tenancy message',
        body: text.trim() || 'A new attachment was shared.',
        data: {
          chatId: access.thread.id,
          messageId: message.id,
          tenancyId: access.tenancy.id,
          propertyId: access.tenancy.propertyId,
        },
        dedupeParts: ['message', message.id, member.userId],
      });
    }
    return presented;
  }

  async read(userId: string, role: PortalRole | null, chatId: string, upToMessageId: string) {
    const access = await this.requireChat(userId, this.requireRole(role), chatId);
    const target = await this.messages.findOne({ where: { id: upToMessageId, threadId: access.thread.id } });
    if (!target) throw new NotFoundException('Message was not found');
    const rows = await this.messages.find({ where: { threadId: access.thread.id, deletedAt: IsNull() } });
    const readAt = new Date();
    for (const row of rows) {
      if (row.senderUserId === userId) continue;
      if (row.createdAt > target.createdAt) continue;
      const existing = await this.receipts.findOne({ where: { messageId: row.id, userId } });
      if (existing) continue;
      await this.receipts.save(this.receipts.create({ messageId: row.id, userId, readAt }));
    }
    const payload = { chatId: access.thread.id, readerId: userId, upToMessageId, readAt: readAt.toISOString() };
    this.presence.emitRead(access.thread.id, payload);
    return payload;
  }

  async attachment(userId: string, role: PortalRole | null, messageId: string) {
    const message = await this.messages.findOne({ where: { id: messageId } });
    if (!message || message.deletedAt) throw new NotFoundException('Attachment was not found');
    await this.requireChat(userId, this.requireRole(role), message.threadId);
    const file = await this.attachments.findOne({ where: { messageId } });
    if (!file) throw new NotFoundException('Attachment was not found');
    return this.storage.deliver(file.storageKey, file.mimeType, file.originalName || 'attachment', true);
  }

  async presentMessage(message: ChatMessage) {
    const sender = await this.users.findOne({ where: { id: message.senderUserId } });
    const membership = await this.participants.findOne({
      where: { threadId: message.threadId, userId: message.senderUserId },
    });
    const file = await this.attachments.findOne({ where: { messageId: message.id } });
    const receipts = await this.receipts.find({ where: { messageId: message.id }, order: { readAt: 'ASC' } });
    const seen = receipts.find((receipt) => receipt.userId !== message.senderUserId);
    return {
      id: message.id,
      chatId: message.threadId,
      clientId: message.clientId ?? null,
      sender: {
        id: message.senderUserId,
        firstName: sender?.firstName || '',
        lastName: sender?.lastName || '',
        role: membership?.side || ParticipantSide.TENANT,
      },
      type: message.messageType || (file ? 'FILE' : 'TEXT'),
      text: message.deletedAt ? null : message.body ?? null,
      attachment: file
        ? { originalName: file.originalName || 'attachment', mimeType: file.mimeType, sizeBytes: file.sizeBytes ?? 0 }
        : null,
      createdAt: message.createdAt.toISOString(),
      readAt: seen ? seen.readAt.toISOString() : null,
    };
  }

  async broadcast(messageId: string) {
    const message = await this.messages.findOne({ where: { id: messageId } });
    if (!message) return;
    this.presence.emitMessage(message.threadId, await this.presentMessage(message));
  }

  private requireRole(role: PortalRole | null): PortalRole {
    if (role === PortalRole.OWNER || role === PortalRole.TENANT || role === PortalRole.MANAGER) return role;
    throw new BadRequestException('Choose a portal role');
  }

  private async visible(userId: string, role: PortalRole) {
    const tenancies = await this.scopedTenancies(userId, role);
    const items = [];
    for (const tenancy of tenancies) {
      const thread = await this.syncTenancy(tenancy.id);
      if (!thread) continue;
      const member = await this.participants.findOne({
        where: { threadId: thread.id, userId, leftAt: IsNull() },
      });
      if (!member) continue;
      items.push(await this.presentChat(thread, tenancy, userId));
    }
    items.sort((a, b) => String(b.lastMessage?.createdAt || '').localeCompare(String(a.lastMessage?.createdAt || '')));
    return items;
  }

  private async scopedTenancies(userId: string, role: PortalRole) {
    if (role === PortalRole.OWNER) {
      return this.tenancies.find({ where: { ownerUserId: userId } });
    }
    if (role === PortalRole.TENANT) {
      return this.tenancies.find({ where: { tenantUserId: userId } });
    }
    const assignments = await this.assignments.find({
      where: { managerUserId: userId, status: AssignmentStatus.ACTIVE },
    });
    const now = Date.now();
    const active = assignments.filter((row) => !row.endsAt || row.endsAt.getTime() > now);
    if (!active.length) return [];
    const links = await this.links.find({ where: { assignmentId: In(active.map((row) => row.id)) } });
    const propertyIds = [...new Set(links.map((link) => link.propertyId))];
    if (!propertyIds.length) return [];
    return this.tenancies.find({ where: { propertyId: In(propertyIds) } });
  }

  private async requireChat(userId: string, role: PortalRole, chatId: string) {
    const thread = await this.threads.findOne({ where: { id: chatId } });
    if (!thread) throw new NotFoundException('Chat was not found');
    await this.syncTenancy(thread.tenancyId);
    const tenancy = await this.tenancies.findOne({ where: { id: thread.tenancyId } });
    if (!tenancy) throw new NotFoundException('Chat was not found');
    const allowed = await this.scopedTenancies(userId, role);
    if (!allowed.some((row) => row.id === tenancy.id)) throw new NotFoundException('Chat was not found');
    const member = await this.participants.findOne({
      where: { threadId: thread.id, userId, leftAt: IsNull() },
    });
    if (!member) throw new NotFoundException('Chat was not found');
    return { thread, tenancy };
  }

  private async presentChat(thread: ChatThread, tenancy: Tenancy, userId: string) {
    const property = await this.properties.findOne({ where: { id: tenancy.propertyId } });
    const members = await this.participants.find({ where: { threadId: thread.id, leftAt: IsNull() } });
    const participants = [];
    for (const member of members) {
      const user = await this.users.findOne({ where: { id: member.userId } });
      participants.push({
        id: member.userId,
        firstName: user?.firstName || '',
        lastName: user?.lastName || '',
        role: member.side,
      });
    }
    const last = await this.messages.findOne({
      where: { threadId: thread.id, deletedAt: IsNull() },
      order: { createdAt: 'DESC' },
    });
    const messages = await this.messages.find({ where: { threadId: thread.id, deletedAt: IsNull() } });
    let unreadCount = 0;
    for (const message of messages) {
      if (message.senderUserId === userId) continue;
      const receipt = await this.receipts.findOne({ where: { messageId: message.id, userId } });
      if (!receipt) unreadCount += 1;
    }
    return {
      id: thread.id,
      tenancyId: tenancy.id,
      property: {
        id: property?.id || tenancy.propertyId,
        visibleCode: property?.visibleCode || '',
        name: property?.name || '',
        propertyType: property?.propertyType || '',
        addressLine: property?.addressLine || '',
        currencyCode: property?.currencyCode || '',
      },
      participants,
      lastMessage: last ? await this.presentMessage(last) : null,
      unreadCount,
    };
  }

  private chatFile(file: Express.Multer.File) {
    const ext = String(file.originalname || '').split('.').pop()?.toLowerCase() || '';
    const chosen = CHAT_TYPES[ext];
    if (!chosen) throw new BadRequestException('This file type is not allowed');
    return chosen;
  }
}
