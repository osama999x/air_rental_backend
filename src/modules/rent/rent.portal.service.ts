import { createHash } from 'crypto';
import {
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Permission } from '../../common/constants/permissions';
import {
  AssignmentSide,
  AssignmentStatus,
  LedgerStatus,
  PortalRole,
  ProofStatus,
  RentStatus,
  TenancyStatus,
} from '../../common/enums';
import { pageResult } from '../../common/dto/page-query.dto';
import { toIsoDate } from '../../common/utils/dates.util';
import { assertAllowedUpload } from '../../common/utils/files.util';
import {
  addAmounts,
  clampRemaining,
  compareAmounts,
  subAmounts,
  sumAmounts,
  zeroAmount,
} from '../../common/utils/money.util';
import {
  ManagerAssignment,
  ManagerAssignmentProperty,
  Property,
  RentObligation,
  RentPayment,
  RentPaymentProof,
  RentSchedule,
  Tenancy,
  User,
} from '../../database/entities';
import { assignmentGrants, hasPermission } from '../access/access.policy';
import { AccessService } from '../access/access.service';
import { AuditService } from '../audit/audit.service';
import { MailService } from '../notifications/mail.service';
import { NotificationsService } from '../notifications/notifications.service';
import { uploadLimitBytes, StorageService } from '../storage/storage.service';
import { toCsv, toSimplePdf, toSpreadsheetXml } from './exports.util';
import {
  addIsoDays,
  dueWindowDays,
  isoDaysBetween,
  isoToday,
  monthBounds,
  shiftMonth,
} from './rent.calendar';
import { confirmedIncome } from './rent.rules';
import { RentService } from './rent.service';

function fail(status: number, message: string, code?: string, extra?: Record<string, unknown>): never {
  throw new HttpException({ message, ...(code ? { code } : {}), ...extra }, status);
}

function money(amount: string | number | null | undefined, currency: string): string {
  return addAmounts(String(amount ?? '0'), '0', currency || 'USD');
}

function apiPath(path: string): string {
  return `/api/v1/${path}`;
}

function systemActor() {
  return { firstName: null, lastName: null, role: null };
}

@Injectable()
export class RentPortalService {
  constructor(
    @InjectRepository(RentObligation) private readonly obligations: Repository<RentObligation>,
    @InjectRepository(RentPayment) private readonly payments: Repository<RentPayment>,
    @InjectRepository(RentPaymentProof) private readonly proofs: Repository<RentPaymentProof>,
    @InjectRepository(RentSchedule) private readonly schedules: Repository<RentSchedule>,
    @InjectRepository(Tenancy) private readonly tenancies: Repository<Tenancy>,
    @InjectRepository(Property) private readonly properties: Repository<Property>,
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(ManagerAssignment) private readonly assignments: Repository<ManagerAssignment>,
    @InjectRepository(ManagerAssignmentProperty) private readonly links: Repository<ManagerAssignmentProperty>,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly mail: MailService,
    private readonly storage: StorageService,
    private readonly config: ConfigService,
    private readonly rent: RentService,
  ) {}

  async schedule(userId: string, role: PortalRole | null, tenancyId: string) {
    const tenancy = await this.visibleTenancy(userId, role, tenancyId, 'RENT_VIEW');
    const schedule = await this.rent.syncSchedule(tenancy.id);
    if (!schedule) throw new NotFoundException('Rent schedule not found');
    return this.presentSchedule(schedule);
  }

  async updateSchedule(userId: string, role: PortalRole | null, tenancyId: string, patch: {
    amount?: string;
    currencyCode?: string;
    dueDay?: number;
    graceDays?: number;
    reminders?: { enabled?: boolean; daysBefore?: number[]; onDueDate?: boolean; daysAfter?: number[] };
  }) {
    const tenancy = await this.visibleTenancy(userId, role, tenancyId, 'AGREEMENT_MANAGE');
    const schedule = await this.rent.syncSchedule(tenancy.id);
    if (!schedule) throw new NotFoundException('Rent schedule not found');
    const changing = [patch.amount, patch.currencyCode, patch.dueDay, patch.graceDays, patch.reminders].some((value) => value != null);
    if (!changing) fail(400, 'Send a field to change');
    const currency = (patch.currencyCode || schedule.currencyCode).toUpperCase();
    if (patch.amount != null && compareAmounts(patch.amount, zeroAmount(currency), currency) <= 0) {
      fail(400, 'Amount must be greater than zero');
    }
    if (patch.dueDay != null && (patch.dueDay < 1 || patch.dueDay > 28)) fail(400, 'Rent due day must be between 1 and 28');
    if (patch.graceDays != null && (patch.graceDays < 0 || patch.graceDays > 28)) fail(400, 'Grace days must be between 0 and 28');
    const amountChanged = patch.amount != null || patch.currencyCode != null || patch.dueDay != null;
    if (patch.amount != null) schedule.amount = patch.amount;
    if (patch.currencyCode) schedule.currencyCode = currency;
    if (patch.dueDay != null) schedule.dueDay = patch.dueDay;
    if (patch.graceDays != null) schedule.graceDays = patch.graceDays;
    if (patch.reminders) {
      schedule.reminders = {
        enabled: patch.reminders.enabled ?? schedule.reminders.enabled,
        daysBefore: patch.reminders.daysBefore ?? schedule.reminders.daysBefore,
        onDueDate: patch.reminders.onDueDate ?? schedule.reminders.onDueDate,
        daysAfter: patch.reminders.daysAfter ?? schedule.reminders.daysAfter,
      };
    }
    const saved = await this.schedules.save(schedule);
    const property = await this.properties.findOne({ where: { id: tenancy.propertyId } });
    if (amountChanged) await this.rent.applyFutureAmounts(saved, property?.timezone);
    await this.auditRent(userId, role, 'rent.schedule_updated', saved.id, tenancy);
    return this.presentSchedule(saved);
  }

  async records(userId: string, role: PortalRole | null, query: {
    tenancyId?: string;
    propertyId?: string;
    status?: string;
    from?: string;
    to?: string;
    page: number;
    pageSize: number;
    sort?: string;
  }) {
    const tenancies = await this.scoped(userId, role, query.tenancyId, query.propertyId);
    await this.prepare(tenancies);
    const ids = tenancies.map((tenancy) => tenancy.id);
    if (!ids.length) return pageResult([], 0, query.page, query.pageSize);
    const open = await this.obligations.find({ where: { tenancyId: In(ids) } });
    for (const row of open) {
      if (row.status !== RentStatus.PAID) await this.rent.refreshStatus(row.id);
    }
    const qb = this.obligations.createQueryBuilder('rent').where('rent.tenancyId IN (:...ids)', { ids });
    if (query.status) {
      const statuses = query.status.split(',').map((item) => item.trim()).filter(Boolean);
      if (statuses.length) qb.andWhere('rent.status IN (:...statuses)', { statuses });
    }
    if (query.from) qb.andWhere('rent.dueDate >= :from', { from: query.from.slice(0, 10) });
    if (query.to) qb.andWhere('rent.dueDate <= :to', { to: query.to.slice(0, 10) });
    const direction = query.sort === 'dueDate:asc' ? 'ASC' : 'DESC';
    const [rows, total] = await qb.orderBy('rent.dueDate', direction)
      .skip((query.page - 1) * query.pageSize)
      .take(query.pageSize)
      .getManyAndCount();
    const items = [];
    for (const row of rows) items.push(await this.presentRecord(row, false));
    return pageResult(items, total, query.page, query.pageSize);
  }

  async record(userId: string, role: PortalRole | null, id: string) {
    const row = await this.visibleRecord(userId, role, id, 'RENT_VIEW');
    await this.rent.refreshStatus(row.id);
    const current = await this.obligations.findOne({ where: { id: row.id } });
    return this.presentRecord(current || row, true);
  }

  async updateRecord(userId: string, role: PortalRole | null, id: string, patch: { amountDue?: string; note?: string }) {
    const row = await this.visibleRecord(userId, role, id, 'RENT_APPROVE');
    if (row.status === RentStatus.PAID || row.status === RentStatus.PARTIAL) {
      fail(400, 'A paid or partly paid month keeps its amount');
    }
    if (patch.amountDue == null && patch.note == null) fail(400, 'Send a field to change');
    if (patch.amountDue != null) {
      if (compareAmounts(patch.amountDue, zeroAmount(row.currencyCode), row.currencyCode) <= 0) {
        fail(400, 'Amount must be greater than zero');
      }
      const payments = await this.payments.find({ where: { obligationId: row.id } });
      const paid = confirmedIncome(payments, row.currencyCode);
      if (compareAmounts(patch.amountDue, paid, row.currencyCode) < 0) {
        fail(400, 'The amount is below what is already paid', 'AMOUNT_EXCEEDS_REMAINING');
      }
      row.amount = patch.amountDue;
    }
    if (patch.note != null) row.note = patch.note;
    await this.obligations.save(row);
    await this.rent.refreshStatus(row.id);
    const tenancy = await this.tenancies.findOne({ where: { id: row.tenancyId } });
    if (tenancy) await this.auditRent(userId, role, 'rent.schedule_updated', row.id, tenancy, { recordId: row.id });
    return this.record(userId, role, row.id);
  }

  async generate(userId: string, role: PortalRole | null, tenancyId: string) {
    await this.visibleTenancy(userId, role, tenancyId, 'RENT_APPROVE');
    const schedule = await this.rent.syncSchedule(tenancyId);
    if (!schedule) throw new NotFoundException('Rent schedule not found');
    return this.records(userId, role, { tenancyId, page: 1, pageSize: 24, sort: 'dueDate:asc' });
  }

  async timeline(userId: string, role: PortalRole | null, id: string) {
    const row = await this.visibleRecord(userId, role, id, 'RENT_VIEW');
    const proofs = await this.proofs.find({ where: { obligationId: row.id }, order: { createdAt: 'ASC' } });
    const payments = await this.payments.find({ where: { obligationId: row.id }, order: { createdAt: 'ASC' } });
    const property = await this.properties.findOne({ where: { id: row.propertyId } });
    const schedule = await this.schedules.findOne({ where: { tenancyId: row.tenancyId } });
    const userIds = [
      ...proofs.flatMap((proof) => [proof.submittedByUserId, proof.reviewedByUserId]),
      ...payments.flatMap((payment) => [payment.createdByUserId, payment.reviewerUserId]),
    ].filter((value): value is string => Boolean(value));
    const people = userIds.length ? await this.users.find({ where: { id: In([...new Set(userIds)]) } }) : [];
    const person = (idValue?: string | null, actedAs?: string | null) => {
      const user = people.find((item) => item.id === idValue);
      if (!user) return null;
      return { firstName: user.firstName, lastName: user.lastName, role: actedAs || null };
    };
    const events: Array<Record<string, unknown>> = [{
      id: `${row.id}:created`,
      type: 'CREATED',
      at: row.createdAt,
      actor: systemActor(),
    }];
    for (const proof of proofs) {
      events.push({
        id: `${proof.id}:submitted`,
        type: 'PROOF_SUBMITTED',
        at: proof.createdAt,
        actor: person(proof.submittedByUserId, proof.submittedRole) || systemActor(),
        amount: money(proof.amount, row.currencyCode),
        note: proof.note || null,
        paymentId: proof.id,
      });
      if (proof.reviewStartedAt) {
        events.push({
          id: `${proof.id}:review`,
          type: 'REVIEW_STARTED',
          at: proof.reviewStartedAt,
          actor: person(proof.reviewedByUserId, proof.reviewedRole) || systemActor(),
          paymentId: proof.id,
        });
      }
      if (proof.status === ProofStatus.APPROVED) {
        events.push({
          id: `${proof.id}:approved`,
          type: 'PAYMENT_APPROVED',
          at: proof.reviewedAt || proof.createdAt,
          actor: person(proof.reviewedByUserId, proof.reviewedRole) || systemActor(),
          amount: money(proof.amount, row.currencyCode),
          note: proof.reviewNotes || null,
          paymentId: proof.id,
        });
      }
      if (proof.status === ProofStatus.REJECTED) {
        events.push({
          id: `${proof.id}:rejected`,
          type: 'PAYMENT_REJECTED',
          at: proof.reviewedAt || proof.createdAt,
          actor: person(proof.reviewedByUserId, proof.reviewedRole) || systemActor(),
          amount: money(proof.amount, row.currencyCode),
          note: proof.rejectionReason || proof.reviewNotes || null,
          paymentId: proof.id,
        });
      }
    }
    for (const payment of payments) {
      if (payment.method === 'PROOF' || payment.idempotencyKey?.startsWith('proof:')) continue;
      events.push({
        id: `${payment.id}:recorded`,
        type: 'PAYMENT_RECORDED',
        at: payment.paidAt || payment.createdAt,
        actor: person(payment.createdByUserId, payment.submittedRole) || systemActor(),
        amount: money(payment.approvedAmount || payment.amount, row.currencyCode),
        note: payment.note || payment.reviewNotes || null,
        paymentId: payment.id,
      });
    }
    const logs = await this.audit.forEntity(row.id);
    for (const log of logs) {
      if (log.action !== 'rent.reminder_sent') continue;
      events.push({
        id: `${log.id}:reminder`,
        type: 'REMINDER_SENT',
        at: log.createdAt,
        actor: systemActor(),
        channel: 'email',
        automatic: log.metadata?.automatic === true || log.metadata?.automatic === 'true',
      });
    }
    if (row.status === RentStatus.PAID) {
      const latest = payments.filter((payment) => payment.status === LedgerStatus.CONFIRMED).at(-1);
      events.push({
        id: `${row.id}:paid`,
        type: 'PAID',
        at: latest?.paidAt || latest?.createdAt || row.updatedAt,
        actor: systemActor(),
      });
    }
    const today = isoToday(property?.timezone);
    const overdueOn = addIsoDays(toIsoDate(row.dueDate), schedule?.graceDays ?? 0);
    const paid = confirmedIncome(payments, row.currencyCode);
    const remaining = clampRemaining(row.amount, paid, row.currencyCode).remaining;
    if (today > overdueOn && compareAmounts(remaining, zeroAmount(row.currencyCode), row.currencyCode) > 0) {
      events.push({
        id: `${row.id}:overdue`,
        type: 'OVERDUE',
        at: `${addIsoDays(overdueOn, 1)}T00:00:00.000Z`,
        actor: systemActor(),
        automatic: true,
      });
    }
    events.sort((left, right) => new Date(String(left.at)).getTime() - new Date(String(right.at)).getTime());
    return events;
  }

  async remind(userId: string, role: PortalRole | null, id: string, message?: string) {
    const row = await this.visibleRecord(userId, role, id, 'RENT_APPROVE');
    const tenancy = await this.tenancies.findOne({ where: { id: row.tenancyId } });
    if (!tenancy?.tenantUserId) fail(400, 'This tenancy has no tenant to remind');
    if (row.lastReminderAt) {
      const elapsed = Date.now() - new Date(row.lastReminderAt).getTime();
      const windowMs = 12 * 60 * 60 * 1000;
      if (elapsed < windowMs) {
        fail(HttpStatus.TOO_MANY_REQUESTS, 'A reminder was already sent for this rent record', undefined, {
          retryAfter: Math.ceil((windowMs - elapsed) / 1000),
        });
      }
    }
    const body = message?.trim() || `Rent of ${money(row.amount, row.currencyCode)} ${row.currencyCode} is due on ${toIsoDate(row.dueDate)}.`;
    const recipients = await this.rentRecipients(row.propertyId, tenancy);
    const sentAt = new Date();
    for (const recipient of recipients) {
      await this.notifications.notify({
        userId: recipient,
        type: 'rent.reminder',
        title: 'Rent reminder',
        body,
        data: { rentRecordId: row.id },
        dedupeParts: ['manual', row.id, sentAt.toISOString()],
      });
    }
    row.lastReminderAt = sentAt;
    await this.obligations.save(row);
    await this.auditRent(userId, role, 'rent.reminder_sent', row.id, tenancy, { automatic: false });
    const preference = await this.notifications.preferencesFor(tenancy.tenantUserId);
    return {
      sentAt: sentAt.toISOString(),
      delivery: { email: this.mail.configured() && preference?.emailEnabled !== false, push: false },
    };
  }

  async extract(file?: Express.Multer.File) {
    if (!file?.buffer?.length) fail(400, 'A PDF or image of the receipt is required');
    try {
      assertAllowedUpload(file.mimetype, file.size, uploadLimitBytes(this.config));
    } catch (error) {
      fail(400, error instanceof Error ? error.message : 'Unsupported file type');
    }
    return {
      amount: null,
      paidOn: null,
      method: null,
      reference: null,
      currencyCode: null,
      confidence: { amount: null, paidOn: null, method: null, reference: null, currencyCode: null },
      needsVerification: true,
      configured: Boolean(this.config.get('AI_API_KEY') && this.config.get('AI_BASE_URL')),
    };
  }

  async submitPayment(
    userId: string,
    role: PortalRole | null,
    recordId: string,
    input: { amount: string; paidOn: string; method: string; reference?: string; note?: string },
    file: Express.Multer.File | undefined,
    idempotencyKey?: string,
  ) {
    const row = await this.obligations.findOne({ where: { id: recordId } });
    if (!row) throw new NotFoundException('Rent record was not found');
    const actor = await this.access.actor(userId, role);
    const approves = hasPermission(actor, row.propertyId, 'RENT_APPROVE', new Date(), row.tenancyId);
    await this.access.assertPermission(userId, role, row.propertyId, approves ? 'RENT_APPROVE' : 'RENT_VIEW', row.tenancyId);
    const property = await this.properties.findOne({ where: { id: row.propertyId } });
    const paidOn = input.paidOn?.slice(0, 10);
    if (!paidOn) fail(400, 'paidOn is required');
    if (paidOn > isoToday(property?.timezone)) fail(400, 'paidOn cannot be in the future');
    const method = (input.method || '').trim();
    if (!method || method.length > 40) fail(400, 'method is required');
    if (compareAmounts(input.amount, zeroAmount(row.currencyCode), row.currencyCode) <= 0) {
      fail(400, 'Amount must be greater than zero');
    }
    const key = idempotencyKey ? `${userId}:${idempotencyKey}`.slice(0, 128) : null;
    if (key) {
      const previousPayment = await this.payments.findOne({ where: { idempotencyKey: key } });
      if (previousPayment) return this.presentLedger(previousPayment, row);
      const previousProof = await this.proofs.findOne({ where: { idempotencyKey: key } });
      if (previousProof) return this.presentProof(previousProof, row);
    }
    await this.rent.refreshStatus(row.id);
    const fresh = await this.obligations.findOne({ where: { id: row.id } });
    if (fresh?.status === RentStatus.PAID) fail(409, 'This rent is already paid', 'RENT_ALREADY_PAID');
    const ledger = await this.payments.find({ where: { obligationId: row.id } });
    const paid = confirmedIncome(ledger, row.currencyCode);
    const remaining = clampRemaining(row.amount, paid, row.currencyCode).remaining;
    if (compareAmounts(remaining, zeroAmount(row.currencyCode), row.currencyCode) === 0) {
      fail(409, 'This rent is already paid', 'RENT_ALREADY_PAID');
    }
    const openProofs = await this.proofs.find({ where: { obligationId: row.id } });
    const pending = sumAmounts(
      openProofs
        .filter((proof) => proof.status === ProofStatus.SUBMITTED || proof.status === ProofStatus.UNDER_REVIEW)
        .map((proof) => proof.amount),
      row.currencyCode,
    );
    const ceiling = addAmounts(remaining, pending, row.currencyCode);
    if (compareAmounts(input.amount, ceiling, row.currencyCode) > 0) {
      fail(400, 'The amount is more than the remaining rent', 'AMOUNT_EXCEEDS_REMAINING');
    }
    await this.assertUnique(row.id, input.reference, file);
    const tenancy = await this.tenancies.findOne({ where: { id: row.tenancyId } });
    if (!approves) {
      if (!file?.buffer?.length) fail(400, 'A receipt file is required');
      const stored = await this.keepFile(file);
      const proof = await this.proofs.save(this.proofs.create({
        obligationId: row.id,
        storageKey: stored.storageKey,
        fileOriginalName: stored.originalName,
        fileMimeType: stored.mimeType,
        fileSizeBytes: stored.size,
        fileHash: stored.hash,
        amount: input.amount,
        status: ProofStatus.SUBMITTED,
        submittedByUserId: userId,
        submittedRole: role,
        paidOn,
        method,
        reference: input.reference || null,
        note: input.note || null,
        idempotencyKey: key,
      }));
      await this.rent.refreshStatus(row.id);
      if (tenancy) {
        await this.auditRent(userId, role, 'rent.proof_submitted', proof.id, tenancy, { rentRecordId: row.id });
        await this.notifyProof(tenancy, row, proof.id);
      }
      return this.presentProof(proof, row);
    }
    const stored = file?.buffer?.length ? await this.keepFile(file) : null;
    const payment = await this.payments.save(this.payments.create({
      obligationId: row.id,
      amount: input.amount,
      approvedAmount: input.amount,
      currencyCode: row.currencyCode,
      method,
      reference: input.reference || null,
      note: input.note || null,
      status: LedgerStatus.CONFIRMED,
      paidAt: new Date(`${paidOn}T00:00:00.000Z`),
      paidOn,
      reviewerUserId: userId,
      createdByUserId: userId,
      submittedRole: role,
      idempotencyKey: key,
      storageKey: stored?.storageKey || null,
      fileOriginalName: stored?.originalName || null,
      fileMimeType: stored?.mimeType || null,
      fileSizeBytes: stored?.size || null,
      fileHash: stored?.hash || null,
    }));
    payment.receiptNumber = this.receiptNumber(payment, paidOn);
    await this.payments.save(payment);
    await this.rent.refreshStatus(row.id);
    if (tenancy) await this.auditRent(userId, role, 'rent.payment_recorded', payment.id, tenancy, { rentRecordId: row.id });
    return this.presentLedger(payment, row);
  }

  async downloadPayment(userId: string, role: PortalRole | null, id: string) {
    const proof = await this.proofs.findOne({ where: { id } });
    if (proof) {
      const row = await this.visibleRecord(userId, role, proof.obligationId, 'RENT_VIEW');
      void row;
      return this.storage.deliver(proof.storageKey, proof.fileMimeType || 'application/octet-stream', proof.fileOriginalName || 'receipt', false);
    }
    const payment = await this.payments.findOne({ where: { id } });
    if (!payment?.storageKey) throw new NotFoundException('Payment file was not found');
    await this.visibleRecord(userId, role, payment.obligationId, 'RENT_VIEW');
    return this.storage.deliver(payment.storageKey, payment.fileMimeType || 'application/octet-stream', payment.fileOriginalName || 'receipt', false);
  }

  async startReview(userId: string, role: PortalRole | null, id: string) {
    const proof = await this.proofs.findOne({ where: { id } });
    if (!proof) {
      const payment = await this.payments.findOne({ where: { id } });
      if (payment) fail(409, 'This payment has already been reviewed', 'PAYMENT_ALREADY_REVIEWED');
      throw new NotFoundException('Payment was not found');
    }
    const row = await this.visibleRecord(userId, role, proof.obligationId, 'RENT_APPROVE');
    if (proof.status === ProofStatus.APPROVED || proof.status === ProofStatus.REJECTED) {
      fail(409, 'This payment has already been reviewed', 'PAYMENT_ALREADY_REVIEWED');
    }
    if (proof.status === ProofStatus.SUBMITTED) {
      proof.status = ProofStatus.UNDER_REVIEW;
      proof.reviewStartedAt = new Date();
      proof.reviewedByUserId = userId;
      proof.reviewedRole = role;
      await this.proofs.save(proof);
      await this.rent.refreshStatus(row.id);
      const tenancy = await this.tenancies.findOne({ where: { id: row.tenancyId } });
      if (tenancy) await this.auditRent(userId, role, 'rent.review_started', proof.id, tenancy, { rentRecordId: row.id });
    }
    return this.presentProof(proof, row);
  }

  async approve(userId: string, role: PortalRole | null, id: string, input: { approvedAmount?: string; note?: string }) {
    const proof = await this.proofs.findOne({ where: { id } });
    if (!proof) throw new NotFoundException('Payment was not found');
    const row = await this.visibleRecord(userId, role, proof.obligationId, 'RENT_APPROVE');
    if (proof.status === ProofStatus.APPROVED || proof.status === ProofStatus.REJECTED) {
      fail(409, 'This payment has already been reviewed', 'PAYMENT_ALREADY_REVIEWED');
    }
    const amount = input.approvedAmount || proof.amount;
    if (compareAmounts(amount, zeroAmount(row.currencyCode), row.currencyCode) <= 0) fail(400, 'Amount must be greater than zero');
    const ledger = await this.payments.find({ where: { obligationId: row.id } });
    const paid = confirmedIncome(ledger, row.currencyCode);
    const remaining = clampRemaining(row.amount, paid, row.currencyCode).remaining;
    if (compareAmounts(remaining, zeroAmount(row.currencyCode), row.currencyCode) === 0) {
      fail(409, 'This rent is already paid', 'RENT_ALREADY_PAID');
    }
    if (compareAmounts(amount, remaining, row.currencyCode) > 0) {
      fail(400, 'The amount is more than the remaining rent', 'AMOUNT_EXCEEDS_REMAINING');
    }
    const paidOn = proof.paidOn || toIsoDate(new Date());
    const payment = await this.payments.save(this.payments.create({
      obligationId: row.id,
      amount,
      approvedAmount: amount,
      currencyCode: row.currencyCode,
      method: proof.method || 'BANK_TRANSFER',
      reference: proof.reference || proof.id,
      note: input.note || proof.note || null,
      status: LedgerStatus.CONFIRMED,
      paidAt: new Date(),
      paidOn,
      reviewerUserId: userId,
      reviewNotes: input.note || null,
      idempotencyKey: `proof:${proof.id}`,
      createdByUserId: proof.submittedByUserId,
      submittedRole: proof.submittedRole,
      receiptNumber: `R-${paidOn.slice(0, 4)}-${proof.id.slice(0, 8).toUpperCase()}`,
    }));
    proof.status = ProofStatus.APPROVED;
    proof.paymentId = payment.id;
    proof.reviewedByUserId = userId;
    proof.reviewedRole = role;
    proof.reviewedAt = new Date();
    proof.reviewNotes = input.note || null;
    await this.proofs.save(proof);
    await this.rent.refreshStatus(row.id);
    const tenancy = await this.tenancies.findOne({ where: { id: row.tenancyId } });
    if (tenancy) {
      await this.auditRent(userId, role, 'rent.payment_approved', proof.id, tenancy, { rentRecordId: row.id, amount });
      await this.notifyDecision(tenancy, proof.submittedByUserId, {
        type: 'rent.payment_approved',
        title: 'Rent payment approved',
        body: `Your payment of ${money(amount, row.currencyCode)} ${row.currencyCode} was approved.`,
        data: { rentRecordId: row.id, paymentId: proof.id },
        dedupeParts: ['approved', proof.id],
      });
    }
    return this.presentProof(proof, row);
  }

  async reject(userId: string, role: PortalRole | null, id: string, reason: string) {
    const proof = await this.proofs.findOne({ where: { id } });
    if (!proof) throw new NotFoundException('Payment was not found');
    const row = await this.visibleRecord(userId, role, proof.obligationId, 'RENT_APPROVE');
    if (proof.status === ProofStatus.APPROVED || proof.status === ProofStatus.REJECTED) {
      fail(409, 'This payment has already been reviewed', 'PAYMENT_ALREADY_REVIEWED');
    }
    const text = (reason || '').trim();
    if (!text) fail(400, 'A rejection reason is required');
    if (text.length > 200) fail(400, 'The rejection reason must be 200 characters or fewer');
    proof.status = ProofStatus.REJECTED;
    proof.rejectionReason = text;
    proof.reviewNotes = text;
    proof.reviewedByUserId = userId;
    proof.reviewedRole = role;
    proof.reviewedAt = new Date();
    await this.proofs.save(proof);
    await this.rent.refreshStatus(row.id);
    const tenancy = await this.tenancies.findOne({ where: { id: row.tenancyId } });
    if (tenancy) {
      await this.auditRent(userId, role, 'rent.payment_rejected', proof.id, tenancy, { rentRecordId: row.id });
      await this.notifyDecision(tenancy, proof.submittedByUserId, {
        type: 'rent.payment_rejected',
        title: 'Rent payment rejected',
        body: text,
        data: { rentRecordId: row.id, paymentId: proof.id },
        dedupeParts: ['rejected', proof.id],
      });
    }
    return this.presentProof(proof, row);
  }

  async withdraw(userId: string, role: PortalRole | null, id: string) {
    const proof = await this.proofs.findOne({ where: { id } });
    if (!proof) throw new NotFoundException('Payment was not found');
    const row = await this.visibleRecord(userId, role, proof.obligationId, 'RENT_VIEW');
    if (proof.submittedByUserId !== userId) throw new ForbiddenException('You can only withdraw your own proof');
    if (proof.status !== ProofStatus.SUBMITTED) fail(400, 'This payment can no longer be withdrawn');
    if (proof.storageKey) await this.storage.remove(proof.storageKey);
    await this.proofs.delete({ id: proof.id });
    await this.rent.refreshStatus(row.id);
    return { id: proof.id, withdrawn: true };
  }

  async listPayments(userId: string, role: PortalRole | null, query: {
    propertyId?: string;
    tenancyId?: string;
    status?: string;
    page: number;
    pageSize: number;
  }) {
    const tenancies = await this.scoped(userId, role, query.tenancyId, query.propertyId);
    const tenancyIds = tenancies.map((tenancy) => tenancy.id);
    if (!tenancyIds.length) return pageResult([], 0, query.page, query.pageSize);
    const records = await this.obligations.find({ where: { tenancyId: In(tenancyIds) } });
    const recordIds = records.map((record) => record.id);
    if (!recordIds.length) return pageResult([], 0, query.page, query.pageSize);
    const wanted = new Set((query.status || '').split(',').map((item) => item.trim()).filter(Boolean));
    const proofs = await this.proofs.find({ where: { obligationId: In(recordIds) } });
    const ledger = await this.payments.find({ where: { obligationId: In(recordIds) } });
    const rows: Array<{ at: number; proof?: RentPaymentProof; payment?: RentPayment; record: RentObligation }> = [];
    for (const proof of proofs) {
      if (wanted.size && !wanted.has(proof.status)) continue;
      const record = records.find((item) => item.id === proof.obligationId);
      if (record) rows.push({ at: new Date(proof.createdAt).getTime(), proof, record });
    }
    for (const payment of ledger) {
      if (payment.method === 'PROOF' || payment.idempotencyKey?.startsWith('proof:')) continue;
      const status = payment.status === LedgerStatus.CONFIRMED
        ? 'APPROVED'
        : payment.status === LedgerStatus.REJECTED
          ? 'REJECTED'
          : 'SUBMITTED';
      if (wanted.size && !wanted.has(status)) continue;
      const record = records.find((item) => item.id === payment.obligationId);
      if (record) rows.push({ at: new Date(payment.createdAt).getTime(), payment, record });
    }
    rows.sort((left, right) => right.at - left.at);
    const pageRows = rows.slice((query.page - 1) * query.pageSize, query.page * query.pageSize);
    const items = [];
    for (const row of pageRows) {
      items.push(row.proof
        ? await this.presentProof(row.proof, row.record)
        : await this.presentLedger(row.payment as RentPayment, row.record));
    }
    return pageResult(items, rows.length, query.page, query.pageSize);
  }

  async receipts(userId: string, role: PortalRole | null, query: { tenancyId?: string; from?: string; to?: string; page: number; pageSize: number }) {
    const tenancies = await this.scoped(userId, role, query.tenancyId);
    const ids = tenancies.map((tenancy) => tenancy.id);
    if (!ids.length) return pageResult([], 0, query.page, query.pageSize);
    const records = await this.obligations.find({ where: { tenancyId: In(ids) } });
    const recordIds = records.map((record) => record.id);
    if (!recordIds.length) return pageResult([], 0, query.page, query.pageSize);
    const rows = await this.payments.find({ where: { obligationId: In(recordIds), status: LedgerStatus.CONFIRMED }, order: { createdAt: 'DESC' } });
    const filtered = rows.filter((payment) => {
      const paidOn = payment.paidOn || toIsoDate(payment.paidAt || payment.createdAt);
      if (query.from && paidOn < query.from.slice(0, 10)) return false;
      if (query.to && paidOn > query.to.slice(0, 10)) return false;
      return true;
    });
    const pageRows = filtered.slice((query.page - 1) * query.pageSize, query.page * query.pageSize);
    const items = [];
    for (const payment of pageRows) {
      if (!payment.receiptNumber) {
        payment.receiptNumber = this.receiptNumber(payment, payment.paidOn || toIsoDate(payment.paidAt || payment.createdAt));
        payment.approvedAmount = payment.approvedAmount || payment.amount;
        await this.payments.save(payment);
      }
      const record = records.find((item) => item.id === payment.obligationId);
      const proof = await this.proofs.findOne({ where: { paymentId: payment.id } });
      items.push({
        id: payment.id,
        number: payment.receiptNumber,
        paymentId: proof?.id || payment.id,
        rentRecordId: payment.obligationId,
        amount: money(payment.approvedAmount || payment.amount, record?.currencyCode || payment.currencyCode),
        currencyCode: record?.currencyCode || payment.currencyCode,
        paidOn: payment.paidOn || toIsoDate(payment.paidAt || payment.createdAt),
        issuedAt: (payment.paidAt || payment.createdAt).toISOString(),
        downloadPath: apiPath(`rent/receipts/${payment.id}/download`),
      });
    }
    return pageResult(items, filtered.length, query.page, query.pageSize);
  }

  async downloadReceipt(userId: string, role: PortalRole | null, id: string) {
    const payment = await this.payments.findOne({ where: { id, status: LedgerStatus.CONFIRMED } });
    if (!payment) throw new NotFoundException('Receipt was not found');
    const row = await this.visibleRecord(userId, role, payment.obligationId, 'RENT_VIEW');
    const property = await this.properties.findOne({ where: { id: row.propertyId } });
    const tenancy = await this.tenancies.findOne({ where: { id: row.tenancyId } });
    const people = await this.users.find({
      where: { id: In([tenancy?.tenantUserId, tenancy?.ownerUserId, payment.reviewerUserId].filter((value): value is string => Boolean(value))) },
    });
    const name = (idValue?: string | null) => {
      const user = people.find((item) => item.id === idValue);
      return user ? [user.firstName, user.lastName].filter(Boolean).join(' ') : '';
    };
    const number = payment.receiptNumber || this.receiptNumber(payment, payment.paidOn || toIsoDate(payment.createdAt));
    const lines = [
      'Air Rental receipt',
      `Receipt ${number}`,
      `Property ${property?.visibleCode || ''} ${property?.name || ''}`,
      `Tenant ${name(tenancy?.tenantUserId)}`,
      `Owner ${name(tenancy?.ownerUserId)}`,
      `Period ${row.periodYear}-${String(row.periodMonth).padStart(2, '0')}`,
      `Amount ${money(payment.approvedAmount || payment.amount, row.currencyCode)} ${row.currencyCode}`,
      `Method ${payment.method}`,
      `Reference ${payment.reference || '-'}`,
      `Approved by ${name(payment.reviewerUserId) || 'Owner'}`,
      `Paid on ${payment.paidOn || toIsoDate(payment.paidAt || payment.createdAt)}`,
    ];
    return { filename: `${number}.pdf`, bytes: toSimplePdf(lines) };
  }

  async summary(userId: string, role: PortalRole | null, month?: string) {
    if (role === PortalRole.TENANT) return this.tenantSummary(userId, role);
    const tenancies = await this.financeTenancies(userId, role);
    if (!tenancies.length && role === PortalRole.MANAGER) {
      throw new ForbiddenException('You cannot view the rent summary');
    }
    await this.prepare(tenancies);
    const ids = tenancies.map((tenancy) => tenancy.id);
    const key = month && /^\d{4}-\d{2}$/.test(month) ? month : isoToday('UTC').slice(0, 7);
    const [year, monthNumber] = key.split('-').map(Number);
    const records = ids.length ? await this.obligations.find({ where: { tenancyId: In(ids) } }) : [];
    for (const record of records) {
      if (record.status !== RentStatus.PAID) await this.rent.refreshStatus(record.id);
    }
    const fresh = ids.length ? await this.obligations.find({ where: { tenancyId: In(ids) } }) : [];
    const inMonth = fresh.filter((record) => toIsoDate(record.dueDate).startsWith(key));
    const currencies = [...new Set(inMonth.map((record) => record.currencyCode))];
    const byCurrency = [];
    for (const currency of currencies) {
      const group = inMonth.filter((record) => record.currencyCode === currency);
      const expected = sumAmounts(group.map((record) => record.amount), currency);
      const collected = sumAmounts(await Promise.all(group.map(async (record) => confirmedIncome(await this.payments.find({ where: { obligationId: record.id } }), currency))), currency);
      byCurrency.push({
        currencyCode: currency,
        expected,
        collected,
        outstanding: clampRemaining(expected, collected, currency).remaining,
      });
    }
    byCurrency.sort((left, right) => compareAmounts(right.expected, left.expected, right.currencyCode));
    const primary = byCurrency[0]?.currencyCode || tenancies[0]?.currencyCode || 'USD';
    const primaryRow = byCurrency.find((row) => row.currencyCode === primary) || {
      currencyCode: primary, expected: money('0', primary), collected: money('0', primary), outstanding: money('0', primary),
    };
    const pending = fresh.length
      ? await this.proofs.count({ where: { obligationId: In(fresh.map((record) => record.id)), status: In([ProofStatus.SUBMITTED, ProofStatus.UNDER_REVIEW]) } })
      : 0;
    const overdueCount = fresh.filter((record) => record.status === RentStatus.OVERDUE || record.status === RentStatus.PROOF_SUBMITTED || record.status === RentStatus.UNDER_REVIEW)
      .filter((record) => toIsoDate(record.dueDate) < isoToday('UTC')).length;
    const trend = [];
    for (let delta = 5; delta >= 0; delta -= 1) {
      const shifted = shiftMonth(year, monthNumber, -delta);
      const label = `${shifted.year}-${String(shifted.month).padStart(2, '0')}`;
      const group = fresh.filter((record) => record.currencyCode === primary && toIsoDate(record.dueDate).startsWith(label));
      const expected = sumAmounts(group.map((record) => record.amount), primary);
      const collected = sumAmounts(await Promise.all(group.map(async (record) => confirmedIncome(await this.payments.find({ where: { obligationId: record.id } }), primary))), primary);
      trend.push({ month: label, expected, collected });
    }
    return {
      currencyCode: primary,
      expected: primaryRow.expected,
      collected: primaryRow.collected,
      outstanding: primaryRow.outstanding,
      pendingReviewCount: pending,
      overdueCount,
      trend,
      byCurrency,
    };
  }

  async statement(userId: string, role: PortalRole | null, query: { from: string; to: string; propertyId?: string; tenancyId?: string }) {
    const from = query.from?.slice(0, 10);
    const to = query.to?.slice(0, 10);
    if (!from || !to) fail(400, 'from and to are required');
    const visible = await this.scoped(userId, role, query.tenancyId, query.propertyId);
    const tenancies = role === PortalRole.TENANT ? visible : await this.financeTenancies(userId, role, query.tenancyId, query.propertyId);
    if (!tenancies.length && visible.length) throw new ForbiddenException('You cannot view this statement');
    const ids = tenancies.map((tenancy) => tenancy.id);
    const records = ids.length ? await this.obligations.find({ where: { tenancyId: In(ids) } }) : [];
    const recordIds = records.map((record) => record.id);
    const payments = recordIds.length ? await this.payments.find({ where: { obligationId: In(recordIds), status: LedgerStatus.CONFIRMED } }) : [];
    const propertyIds = [...new Set(records.map((record) => record.propertyId))];
    const tenantIds = tenancies.map((tenancy) => tenancy.tenantUserId).filter((value): value is string => Boolean(value));
    const properties = propertyIds.length ? await this.properties.find({ where: { id: In(propertyIds) } }) : [];
    const tenants = tenantIds.length ? await this.users.find({ where: { id: In(tenantIds) } }) : [];
    const openingCharges = records.filter((record) => toIsoDate(record.dueDate) < from);
    const openingPaid = payments.filter((payment) => (payment.paidOn || toIsoDate(payment.paidAt || payment.createdAt)) < from);
    const currency = records[0]?.currencyCode || tenancies[0]?.currencyCode || 'USD';
    const same = (code: string) => code === currency;
    const openingBalance = subAmounts(
      sumAmounts(openingCharges.filter((record) => same(record.currencyCode)).map((record) => record.amount), currency),
      sumAmounts(openingPaid.filter((payment) => same(payment.currencyCode)).map((payment) => payment.approvedAmount || payment.amount), currency),
      currency,
    );
    const rows: Array<{
      date: string;
      type: 'CHARGE' | 'PAYMENT';
      rentRecordId: string;
      paymentId: string | null;
      property: { id: string; visibleCode: string; name: string } | null;
      tenant: { id: string; firstName: string; lastName: string } | null;
      description: string;
      method: string | null;
      reference: string | null;
      amount: string;
      currencyCode: string;
    }> = [];
    for (const record of records.filter((item) => {
      const due = toIsoDate(item.dueDate);
      return due >= from && due <= to;
    })) {
      const tenancy = tenancies.find((item) => item.id === record.tenancyId);
      const property = properties.find((item) => item.id === record.propertyId);
      const tenant = tenants.find((item) => item.id === tenancy?.tenantUserId);
      rows.push({
        date: toIsoDate(record.dueDate),
        type: 'CHARGE',
        rentRecordId: record.id,
        paymentId: null,
        property: property ? { id: property.id, visibleCode: property.visibleCode, name: property.name } : null,
        tenant: tenant ? { id: tenant.id, firstName: tenant.firstName, lastName: tenant.lastName } : null,
        description: `Rent ${record.periodYear}-${String(record.periodMonth).padStart(2, '0')}`,
        method: null,
        reference: null,
        amount: money(record.amount, record.currencyCode),
        currencyCode: record.currencyCode,
      });
    }
    for (const payment of payments) {
      const paidOn = payment.paidOn || toIsoDate(payment.paidAt || payment.createdAt);
      if (paidOn < from || paidOn > to) continue;
      const record = records.find((item) => item.id === payment.obligationId);
      const tenancy = tenancies.find((item) => item.id === record?.tenancyId);
      const property = properties.find((item) => item.id === record?.propertyId);
      const tenant = tenants.find((item) => item.id === tenancy?.tenantUserId);
      rows.push({
        date: paidOn,
        type: 'PAYMENT',
        rentRecordId: payment.obligationId,
        paymentId: payment.id,
        property: property ? { id: property.id, visibleCode: property.visibleCode, name: property.name } : null,
        tenant: tenant ? { id: tenant.id, firstName: tenant.firstName, lastName: tenant.lastName } : null,
        description: 'Rent payment',
        method: payment.method,
        reference: payment.reference || null,
        amount: money(payment.approvedAmount || payment.amount, payment.currencyCode),
        currencyCode: payment.currencyCode,
      });
    }
    rows.sort((left, right) => String(left.date).localeCompare(String(right.date)));
    let balance = openingBalance;
    const withBalance = rows.map((row) => {
      if (row.currencyCode === currency) {
        balance = row.type === 'CHARGE'
          ? addAmounts(balance, String(row.amount), currency)
          : subAmounts(balance, String(row.amount), currency);
      }
      return { ...row, balance };
    });
    const charges = withBalance.filter((row) => row.type === 'CHARGE' && row.currencyCode === currency);
    const paidRows = withBalance.filter((row) => row.type === 'PAYMENT' && row.currencyCode === currency);
    return {
      openingBalance,
      closingBalance: balance,
      totals: {
        due: sumAmounts(charges.map((row) => String(row.amount)), currency),
        paid: sumAmounts(paidRows.map((row) => String(row.amount)), currency),
        outstanding: balance,
      },
      currencyCode: currency,
      rows: withBalance,
    };
  }

  async exportStatement(userId: string, role: PortalRole | null, query: { from: string; to: string; propertyId?: string; tenancyId?: string; format?: string }) {
    const statement = await this.statement(userId, role, query);
    const flat = statement.rows.map((row) => ({
      date: String(row.date),
      type: String(row.type),
      description: String(row.description),
      method: row.method ? String(row.method) : '',
      reference: row.reference ? String(row.reference) : '',
      amount: String(row.amount),
      balance: String(row.balance),
      currency: String(row.currencyCode),
    }));
    const format = (query.format || 'csv').toLowerCase();
    if (format === 'pdf') {
      return {
        type: 'application/pdf',
        filename: 'rent-statement.pdf',
        body: toSimplePdf(['Air Rental rent statement', ...flat.map((row) => `${row.date} ${row.type} ${row.amount} ${row.balance}`)]),
      };
    }
    if (format === 'xlsx' || format === 'xls') {
      return {
        type: 'application/vnd.ms-excel',
        filename: 'rent-statement.xls',
        body: toSpreadsheetXml(flat),
      };
    }
    return { type: 'text/csv', filename: 'rent-statement.csv', body: toCsv(flat) };
  }

  private async tenantSummary(userId: string, role: PortalRole | null) {
    const tenancies = await this.scoped(userId, role);
    await this.prepare(tenancies);
    const ids = tenancies.map((tenancy) => tenancy.id);
    const records = ids.length ? await this.obligations.find({ where: { tenancyId: In(ids) }, order: { dueDate: 'ASC' } }) : [];
    for (const record of records) {
      if (record.status !== RentStatus.PAID) await this.rent.refreshStatus(record.id);
    }
    const fresh = ids.length ? await this.obligations.find({ where: { tenancyId: In(ids) }, order: { dueDate: 'ASC' } }) : [];
    const open = fresh.filter((record) => record.status !== RentStatus.PAID);
    const next = open[0] || null;
    return {
      nextDue: next ? await this.presentRecord(next, false) : null,
      overdueCount: fresh.filter((record) => record.status === RentStatus.OVERDUE).length,
    };
  }

  private async prepare(tenancies: Tenancy[]) {
    for (const tenancy of tenancies) {
      if (tenancy.status === TenancyStatus.ACTIVE) await this.rent.syncSchedule(tenancy.id);
    }
  }

  private async scoped(userId: string, role: PortalRole | null, tenancyId?: string, propertyId?: string) {
    const actor = await this.access.actor(userId, role);
    let rows: Tenancy[] = [];
    if (role === PortalRole.OWNER) rows = await this.tenancies.find({ where: { ownerUserId: userId } });
    else if (role === PortalRole.TENANT) rows = await this.tenancies.find({ where: { tenantUserId: userId } });
    else if (role === PortalRole.MANAGER) {
      const propertyIds = actor.assignments
        .filter((item) => item.status === AssignmentStatus.ACTIVE && (item.permissions.includes('RENT') || assignmentGrants(item.permissions, Permission.RENT_VIEW)))
        .flatMap((item) => item.propertyIds);
      rows = propertyIds.length ? await this.tenancies.find({ where: { propertyId: In(propertyIds) } }) : [];
    }
    if (tenancyId) {
      const tenancy = rows.find((item) => item.id === tenancyId) || await this.tenancies.findOne({ where: { id: tenancyId } });
      if (!tenancy) throw new NotFoundException('Tenancy was not found');
      await this.access.assertPermission(userId, role, tenancy.propertyId, 'RENT_VIEW', tenancy.id);
      rows = [tenancy];
    }
    if (propertyId) {
      await this.access.assertProperty(userId, role, propertyId);
      rows = rows.filter((item) => item.propertyId === propertyId);
      if (!rows.length) throw new NotFoundException('Property was not found');
    }
    return rows;
  }

  private async financeTenancies(userId: string, role: PortalRole | null, tenancyId?: string, propertyId?: string) {
    const rows = await this.scoped(userId, role, tenancyId, propertyId);
    const allowed: Tenancy[] = [];
    for (const tenancy of rows) {
      const actor = await this.access.actor(userId, role);
      if (hasPermission(actor, tenancy.propertyId, 'FINANCE_VIEW', new Date(), tenancy.id)) allowed.push(tenancy);
    }
    return allowed;
  }

  private async visibleTenancy(userId: string, role: PortalRole | null, tenancyId: string, permission: 'RENT_VIEW' | 'RENT_APPROVE' | 'AGREEMENT_MANAGE') {
    const tenancy = await this.tenancies.findOne({ where: { id: tenancyId } });
    if (!tenancy) throw new NotFoundException('Tenancy was not found');
    await this.access.assertPermission(userId, role, tenancy.propertyId, permission, tenancy.id);
    return tenancy;
  }

  private async visibleRecord(userId: string, role: PortalRole | null, id: string, permission: 'RENT_VIEW' | 'RENT_APPROVE') {
    const row = await this.obligations.findOne({ where: { id } });
    if (!row) throw new NotFoundException('Rent record was not found');
    await this.access.assertPermission(userId, role, row.propertyId, permission, row.tenancyId);
    return row;
  }

  private presentSchedule(schedule: RentSchedule) {
    return {
      id: schedule.id,
      tenancyId: schedule.tenancyId,
      amount: money(schedule.amount, schedule.currencyCode),
      currencyCode: schedule.currencyCode,
      dueDay: schedule.dueDay,
      startDate: toIsoDate(schedule.startDate),
      endDate: schedule.endDate ? toIsoDate(schedule.endDate) : null,
      graceDays: schedule.graceDays,
      reminders: schedule.reminders,
    };
  }

  private async presentRecord(row: RentObligation, withPayments: boolean) {
    const property = await this.properties.findOne({ where: { id: row.propertyId } });
    const tenancy = await this.tenancies.findOne({ where: { id: row.tenancyId } });
    const tenant = tenancy?.tenantUserId ? await this.users.findOne({ where: { id: tenancy.tenantUserId } }) : null;
    const schedule = await this.schedules.findOne({ where: { tenancyId: row.tenancyId } });
    const ledger = await this.payments.find({ where: { obligationId: row.id }, order: { createdAt: 'ASC' } });
    const proofs = await this.proofs.find({ where: { obligationId: row.id }, order: { createdAt: 'ASC' } });
    const paid = confirmedIncome(ledger, row.currencyCode);
    const pending = sumAmounts(
      proofs.filter((proof) => proof.status === ProofStatus.SUBMITTED || proof.status === ProofStatus.UNDER_REVIEW).map((proof) => proof.amount),
      row.currencyCode,
    );
    const remaining = clampRemaining(row.amount, paid, row.currencyCode).remaining;
    const today = isoToday(property?.timezone);
    const overdueOn = addIsoDays(toIsoDate(row.dueDate), schedule?.graceDays ?? 0);
    const open = compareAmounts(remaining, zeroAmount(row.currencyCode), row.currencyCode) > 0;
    const overdue = open && today > overdueOn;
    const bounds = monthBounds(row.periodYear, row.periodMonth);
    const presented: Record<string, unknown> = {
      id: row.id,
      tenancyId: row.tenancyId,
      property: property ? { id: property.id, visibleCode: property.visibleCode, name: property.name } : null,
      tenant: tenant ? { id: tenant.id, firstName: tenant.firstName, lastName: tenant.lastName } : null,
      periodStart: bounds.start,
      periodEnd: bounds.end,
      dueDate: toIsoDate(row.dueDate),
      amountDue: money(row.amount, row.currencyCode),
      amountPaid: paid,
      amountPending: pending,
      amountRemaining: remaining,
      currencyCode: row.currencyCode,
      status: row.status,
      isOverdue: overdue,
      daysOverdue: overdue ? isoDaysBetween(overdueOn, today) : 0,
      lastReminderAt: row.lastReminderAt ? new Date(row.lastReminderAt).toISOString() : null,
      note: row.note || null,
    };
    if (withPayments) {
      const views = [];
      for (const proof of proofs) views.push(await this.presentProof(proof, row));
      for (const payment of ledger) {
        if (payment.method === 'PROOF' || payment.idempotencyKey?.startsWith('proof:')) continue;
        views.push(await this.presentLedger(payment, row));
      }
      presented.payments = views;
    }
    return presented;
  }

  private async presentProof(proof: RentPaymentProof, row: RentObligation) {
    const people = await this.users.find({
      where: { id: In([proof.submittedByUserId, proof.reviewedByUserId].filter((value): value is string => Boolean(value))) },
    });
    const person = (idValue?: string | null, actedAs?: string | null) => {
      const user = people.find((item) => item.id === idValue);
      if (!user) return null;
      return { id: user.id, firstName: user.firstName, lastName: user.lastName, role: actedAs || null };
    };
    const ledger = proof.paymentId ? await this.payments.findOne({ where: { id: proof.paymentId } }) : null;
    return {
      id: proof.id,
      rentRecordId: proof.obligationId,
      amount: money(proof.amount, row.currencyCode),
      paidOn: proof.paidOn || null,
      method: proof.method || null,
      reference: proof.reference || null,
      note: proof.note || null,
      status: proof.status,
      approvedAmount: proof.status === ProofStatus.APPROVED ? money(ledger?.approvedAmount || proof.amount, row.currencyCode) : null,
      rejectionReason: proof.rejectionReason || null,
      file: proof.storageKey ? {
        originalName: proof.fileOriginalName,
        mimeType: proof.fileMimeType,
        sizeBytes: proof.fileSizeBytes,
        downloadPath: apiPath(`rent/payments/${proof.id}/download`),
      } : null,
      extracted: null,
      submittedBy: person(proof.submittedByUserId, proof.submittedRole),
      reviewedBy: person(proof.reviewedByUserId, proof.reviewedRole),
      createdAt: proof.createdAt,
      reviewedAt: proof.reviewedAt || null,
      receipt: ledger && proof.status === ProofStatus.APPROVED ? {
        id: ledger.id,
        number: ledger.receiptNumber,
        downloadPath: apiPath(`rent/receipts/${ledger.id}/download`),
      } : null,
    };
  }

  private async presentLedger(payment: RentPayment, row: RentObligation) {
    const people = await this.users.find({
      where: { id: In([payment.createdByUserId, payment.reviewerUserId].filter((value): value is string => Boolean(value))) },
    });
    const person = (idValue?: string | null, actedAs?: string | null) => {
      const user = people.find((item) => item.id === idValue);
      if (!user) return null;
      return { id: user.id, firstName: user.firstName, lastName: user.lastName, role: actedAs || null };
    };
    const approved = payment.status === LedgerStatus.CONFIRMED;
    return {
      id: payment.id,
      rentRecordId: payment.obligationId,
      amount: money(payment.amount, row.currencyCode),
      paidOn: payment.paidOn || (payment.paidAt ? toIsoDate(payment.paidAt) : null),
      method: payment.method,
      reference: payment.reference || null,
      note: payment.note || payment.reviewNotes || null,
      status: approved ? 'APPROVED' : payment.status === LedgerStatus.REJECTED ? 'REJECTED' : 'SUBMITTED',
      approvedAmount: approved ? money(payment.approvedAmount || payment.amount, row.currencyCode) : null,
      rejectionReason: null,
      file: payment.storageKey ? {
        originalName: payment.fileOriginalName,
        mimeType: payment.fileMimeType,
        sizeBytes: payment.fileSizeBytes,
        downloadPath: apiPath(`rent/payments/${payment.id}/download`),
      } : null,
      extracted: null,
      submittedBy: person(payment.createdByUserId, payment.submittedRole),
      reviewedBy: person(payment.reviewerUserId, payment.submittedRole),
      createdAt: payment.createdAt,
      reviewedAt: payment.paidAt || null,
      receipt: approved ? {
        id: payment.id,
        number: payment.receiptNumber,
        downloadPath: apiPath(`rent/receipts/${payment.id}/download`),
      } : null,
    };
  }

  private async assertUnique(obligationId: string, reference?: string, file?: Express.Multer.File) {
    if (reference) {
      const proof = await this.proofs.findOne({ where: { obligationId, reference } });
      const payment = await this.payments.findOne({ where: { obligationId, reference } });
      if ((proof && proof.status !== ProofStatus.REJECTED) || (payment && payment.status !== LedgerStatus.REJECTED)) {
        fail(409, 'A payment with this reference already exists', 'DUPLICATE_PAYMENT');
      }
    }
    if (file?.buffer?.length) {
      const hash = createHash('sha256').update(file.buffer).digest('hex');
      const proof = await this.proofs.findOne({ where: { obligationId, fileHash: hash } });
      const payment = await this.payments.findOne({ where: { obligationId, fileHash: hash } });
      if ((proof && proof.status !== ProofStatus.REJECTED) || (payment && payment.status !== LedgerStatus.REJECTED)) {
        fail(409, 'This receipt was already submitted', 'DUPLICATE_PAYMENT');
      }
    }
  }

  private async keepFile(file: Express.Multer.File) {
    try {
      assertAllowedUpload(file.mimetype, file.size, uploadLimitBytes(this.config));
    } catch (error) {
      fail(400, error instanceof Error ? error.message : 'Unsupported file type');
    }
    const stored = await this.storage.keep({ file });
    if (!stored) fail(400, 'A receipt file is required');
    return { ...stored, hash: createHash('sha256').update(file.buffer).digest('hex') };
  }

  private receiptNumber(payment: RentPayment, paidOn: string) {
    return `R-${paidOn.slice(0, 4)}-${payment.id.slice(0, 8).toUpperCase()}`;
  }

  private async rentRecipients(propertyId: string, tenancy: Tenancy) {
    const recipients = new Set<string>();
    if (tenancy.tenantUserId) recipients.add(tenancy.tenantUserId);
    const links = await this.links.find({ where: { propertyId } });
    if (!links.length) return [...recipients];
    const assignments = await this.assignments.find({
      where: { id: In(links.map((link) => link.assignmentId)), status: AssignmentStatus.ACTIVE },
    });
    for (const assignment of assignments) {
      if (!assignment.managerUserId) continue;
      if (assignment.tenancyId && assignment.tenancyId !== tenancy.id) continue;
      if (assignment.permissions.includes('RENT') || assignmentGrants(assignment.permissions, Permission.RENT_VIEW)) {
        recipients.add(assignment.managerUserId);
      }
    }
    return [...recipients];
  }

  private async notifyDecision(
    tenancy: Tenancy,
    submitterId: string | null | undefined,
    input: { type: string; title: string; body: string; data: Record<string, string>; dedupeParts: string[] },
  ) {
    const recipients = new Set<string>();
    if (submitterId) recipients.add(submitterId);
    if (tenancy.tenantUserId) recipients.add(tenancy.tenantUserId);
    for (const userId of recipients) {
      await this.notifications.notify({ userId, ...input });
    }
  }

  private async notifyProof(tenancy: Tenancy, row: RentObligation, paymentId: string) {
    const recipients = new Set<string>([tenancy.ownerUserId]);
    const links = await this.links.find({ where: { propertyId: row.propertyId } });
    if (links.length) {
      const assignments = await this.assignments.find({
        where: { id: In(links.map((link) => link.assignmentId)), status: AssignmentStatus.ACTIVE, side: AssignmentSide.OWNER },
      });
      for (const assignment of assignments) {
        if (assignment.managerUserId && (assignment.permissions.includes('RENT') || assignmentGrants(assignment.permissions, Permission.RENT_VIEW))) {
          recipients.add(assignment.managerUserId);
        }
      }
    }
    for (const userId of recipients) {
      await this.notifications.notify({
        userId,
        type: 'rent.proof_submitted',
        title: 'Rent proof submitted',
        body: `A rent payment of ${money(row.amount, row.currencyCode)} ${row.currencyCode} is waiting for review.`,
        data: { rentRecordId: row.id, paymentId },
        dedupeParts: ['proof', paymentId, userId],
      });
    }
  }

  private async auditRent(
    userId: string,
    role: PortalRole | null,
    action: string,
    entityId: string,
    tenancy: Tenancy,
    metadata?: Record<string, string | number | boolean | null>,
  ) {
    await this.audit.record({
      actorUserId: userId,
      actorType: 'USER',
      activeRole: role,
      action,
      entityType: 'rent_obligation',
      entityId,
      propertyId: tenancy.propertyId,
      tenancyId: tenancy.id,
      metadata,
    });
  }

}
