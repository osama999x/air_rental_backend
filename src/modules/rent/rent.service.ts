import {
  BadRequestException,
  Injectable,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import { AgreementStatus, AssignmentStatus, LedgerStatus, PortalRole, ProofStatus, RentStatus, TenancyStatus } from '../../common/enums';
import { toIsoDate } from '../../common/utils/dates.util';
import {
  clampRemaining,
  compareAmounts,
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
  TenancyAgreement,
} from '../../database/entities';
import { Permission } from '../../common/constants/permissions';
import { assignmentGrants } from '../access/access.policy';
import { AccessService } from '../access/access.service';
import { AuditService } from '../audit/audit.service';
import { JobsService } from '../jobs/jobs.service';
import { NotificationsService } from '../notifications/notifications.service';
import { StorageService } from '../storage/storage.service';
import { confirmedIncome, deriveRentStatus } from './rent.rules';
import { buildDedupeKey } from '../notifications/notification.rules';
import {
  DEFAULT_REMINDERS,
  dueDateFor,
  dueWindowDays,
  isoDaysBetween,
  isoToday,
  monthBounds,
  shiftMonth,
} from './rent.calendar';

@Injectable()
export class RentService implements OnModuleInit {
  constructor(
    @InjectRepository(RentObligation) private readonly obligations: Repository<RentObligation>,
    @InjectRepository(RentPayment) private readonly payments: Repository<RentPayment>,
    @InjectRepository(RentPaymentProof) private readonly proofs: Repository<RentPaymentProof>,
    @InjectRepository(Tenancy) private readonly tenancies: Repository<Tenancy>,
    @InjectRepository(TenancyAgreement) private readonly agreements: Repository<TenancyAgreement>,
    @InjectRepository(Property) private readonly properties: Repository<Property>,
    @InjectRepository(RentSchedule) private readonly schedules: Repository<RentSchedule>,
    @InjectRepository(ManagerAssignment) private readonly assignments: Repository<ManagerAssignment>,
    @InjectRepository(ManagerAssignmentProperty) private readonly assignmentLinks: Repository<ManagerAssignmentProperty>,
    private readonly dataSource: DataSource,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly jobs: JobsService,
    private readonly storage: StorageService,
  ) {}

  onModuleInit() {
    this.jobs.register('rent.scan', async () => this.scan());
  }

  async generate(userId: string, role: PortalRole | null, tenancyId: string, from: string, to: string) {
    const tenancy = await this.ownedTenancy(userId, role, tenancyId, 'RENT_APPROVE');
    const agreement = await this.agreements.findOne({
      where: { tenancyId, status: 'ACTIVE' as any },
      order: { version: 'DESC' },
    });
    if (!agreement) throw new BadRequestException('An active agreement is required');
    const created = [];
    let cursor = new Date(`${from}T00:00:00.000Z`);
    const end = new Date(`${to}T00:00:00.000Z`);
    while (cursor <= end) {
      const year = cursor.getUTCFullYear();
      const month = cursor.getUTCMonth() + 1;
      const dueDay = String(agreement.rentDueDay).padStart(2, '0');
      const dueDate = `${year}-${String(month).padStart(2, '0')}-${dueDay}`;
      const existing = await this.obligations.findOne({
        where: { tenancyId, periodYear: year, periodMonth: month },
      });
      if (!existing) {
        const today = toIsoDate(new Date());
        const status = deriveRentStatus({
          amount: agreement.monthlyRent,
          confirmedAmount: zeroAmount(agreement.currencyCode),
          currency: agreement.currencyCode,
          dueDate,
          today,
          pendingProof: false,
          proofUnderReview: false,
        });
        created.push(await this.obligations.save(this.obligations.create({
          tenancyId,
          agreementId: agreement.id,
          propertyId: tenancy.propertyId,
          periodYear: year,
          periodMonth: month,
          dueDate,
          amount: agreement.monthlyRent,
          currencyCode: agreement.currencyCode,
          status,
        })));
      }
      cursor = new Date(Date.UTC(year, month, 1));
    }
    return created;
  }

  async list(userId: string, role: PortalRole | null, tenancyId?: string) {
    const rows = tenancyId
      ? await this.obligations.find({ where: { tenancyId }, order: { dueDate: 'ASC' } })
      : await this.obligations.find({ order: { dueDate: 'DESC' }, take: 200 });
    const visible = [];
    for (const row of rows) {
      try {
        await this.access.assertPermission(userId, role, row.propertyId, 'RENT_VIEW', row.tenancyId);
        visible.push(await this.withTotals(row));
      } catch {
        continue;
      }
    }
    return visible;
  }

  async submitProof(
    userId: string,
    role: PortalRole | null,
    obligationId: string,
    amount: string,
    file?: Express.Multer.File,
    data?: string,
    fileName?: string,
  ) {
    const obligation = await this.obligations.findOne({ where: { id: obligationId } });
    if (!obligation) throw new NotFoundException('Rent obligation was not found');
    await this.access.assertPermission(userId, role, obligation.propertyId, 'RENT_VIEW', obligation.tenancyId);
    const stored = await this.storage.keep({ file, data, fileName });
    if (!stored) throw new BadRequestException('A payment proof file is required');
    if (compareAmounts(amount, zeroAmount(obligation.currencyCode), obligation.currencyCode) <= 0) {
      throw new BadRequestException('Proof amount must be greater than zero');
    }
    const proof = await this.proofs.save(this.proofs.create({
      obligationId,
      storageKey: stored.storageKey,
      amount,
      status: ProofStatus.SUBMITTED,
      submittedByUserId: userId,
    }));
    await this.refreshStatus(obligationId);
    const tenancy = await this.tenancies.findOne({ where: { id: obligation.tenancyId } });
    if (tenancy) {
      await this.notifications.notify({
        userId: tenancy.ownerUserId,
        type: 'rent.proof_submitted',
        title: 'Payment proof submitted',
        body: 'A rent payment proof is waiting for review.',
        dedupeParts: ['proof', proof.id],
      });
    }
    await this.audit.record({
      actorUserId: userId,
      actorType: 'USER',
      activeRole: role,
      action: 'rent.proof_submitted',
      entityType: 'rent_payment_proof',
      entityId: proof.id,
      propertyId: obligation.propertyId,
      tenancyId: obligation.tenancyId,
    });
    return proof;
  }

  async decideProof(
    userId: string,
    role: PortalRole | null,
    proofId: string,
    approve: boolean,
    notes?: string,
    idempotencyKey?: string,
  ) {
    const proof = await this.proofs.findOne({ where: { id: proofId } });
    if (!proof) throw new NotFoundException('Payment proof was not found');
    const obligation = await this.obligations.findOne({ where: { id: proof.obligationId } });
    await this.access.assertPermission(userId, role, obligation.propertyId, 'RENT_APPROVE', obligation.tenancyId);
    if (proof.status === ProofStatus.APPROVED || proof.status === ProofStatus.REJECTED) {
      return proof;
    }
    if (!approve && !notes) throw new BadRequestException('A rejection reason is required');
    await this.dataSource.transaction(async (manager) => {
      if (approve) {
        if (idempotencyKey) {
          const existing = await manager.findOne(RentPayment, { where: { idempotencyKey } });
          if (existing) return;
        }
        const payment = await manager.save(manager.create(RentPayment, {
          obligationId: obligation.id,
          amount: proof.amount,
          currencyCode: obligation.currencyCode,
          method: 'PROOF',
          reference: proof.id,
          status: LedgerStatus.CONFIRMED,
          paidAt: new Date(),
          reviewerUserId: userId,
          reviewNotes: notes,
          idempotencyKey: idempotencyKey || `proof:${proof.id}`,
          createdByUserId: userId,
        }));
        await manager.update(RentPaymentProof, { id: proof.id }, {
          status: ProofStatus.APPROVED,
          paymentId: payment.id,
          reviewedByUserId: userId,
          reviewedAt: new Date(),
          reviewNotes: notes,
        });
      } else {
        await manager.update(RentPaymentProof, { id: proof.id }, {
          status: ProofStatus.REJECTED,
          reviewedByUserId: userId,
          reviewedAt: new Date(),
          reviewNotes: notes,
        });
      }
    });
    await this.refreshStatus(obligation.id);
    await this.audit.record({
      actorUserId: userId,
      actorType: 'USER',
      activeRole: role,
      action: approve ? 'rent.proof_approved' : 'rent.proof_rejected',
      entityType: 'rent_payment_proof',
      entityId: proof.id,
      propertyId: obligation.propertyId,
      tenancyId: obligation.tenancyId,
    });
    return this.proofs.findOne({ where: { id: proof.id } });
  }

  async recordPayment(
    userId: string,
    role: PortalRole | null,
    obligationId: string,
    input: { amount: string; method: string; reference?: string; idempotencyKey?: string },
  ) {
    const obligation = await this.obligations.findOne({ where: { id: obligationId } });
    if (!obligation) throw new NotFoundException('Rent obligation was not found');
    await this.access.assertPermission(userId, role, obligation.propertyId, 'RENT_APPROVE', obligation.tenancyId);
    if (input.idempotencyKey) {
      const existing = await this.payments.findOne({ where: { idempotencyKey: input.idempotencyKey } });
      if (existing) return existing;
    }
    const totals = await this.withTotals(obligation);
    if (compareAmounts(input.amount, totals.remaining, obligation.currencyCode) > 0) {
      throw new BadRequestException('Payment exceeds the remaining balance. Record the extra as a separate credit note instead.');
    }
    const payment = await this.payments.save(this.payments.create({
      obligationId,
      amount: input.amount,
      currencyCode: obligation.currencyCode,
      method: input.method,
      reference: input.reference,
      status: LedgerStatus.CONFIRMED,
      paidAt: new Date(),
      reviewerUserId: userId,
      idempotencyKey: input.idempotencyKey,
      createdByUserId: userId,
    }));
    await this.refreshStatus(obligationId);
    await this.audit.record({
      actorUserId: userId,
      actorType: 'USER',
      activeRole: role,
      action: 'rent.payment_recorded',
      entityType: 'rent_payment',
      entityId: payment.id,
      propertyId: obligation.propertyId,
      tenancyId: obligation.tenancyId,
    });
    return payment;
  }

  async statement(userId: string, role: PortalRole | null, from: string, to: string, propertyId?: string) {
    const rows = await this.list(userId, role);
    return rows
      .filter((row) => row.dueDate >= from && row.dueDate <= to)
      .filter((row) => !propertyId || row.propertyId === propertyId)
      .map((row) => ({
        period: `${row.periodYear}-${String(row.periodMonth).padStart(2, '0')}`,
        propertyId: row.propertyId,
        amount: row.amount,
        paid: row.confirmedAmount,
        remaining: row.remaining,
        status: row.status,
        currency: row.currencyCode,
        transactions: row.transactions,
      }));
  }

  async remind(userId: string, role: PortalRole | null, obligationId: string) {
    const obligation = await this.obligations.findOne({ where: { id: obligationId } });
    if (!obligation) throw new NotFoundException('Rent obligation was not found');
    await this.access.assertPermission(userId, role, obligation.propertyId, 'RENT_APPROVE', obligation.tenancyId);
    const tenancy = await this.tenancies.findOne({ where: { id: obligation.tenancyId } });
    if (!tenancy?.tenantUserId) throw new BadRequestException('This tenancy has no tenant to remind');
    await this.notifications.notify({
      userId: tenancy.tenantUserId,
      type: 'rent.reminder',
      title: 'Rent reminder',
      body: `Rent of ${obligation.amount} ${obligation.currencyCode} is due on ${obligation.dueDate}.`,
      dedupeParts: ['manual', obligation.id, toIsoDate(new Date())],
    });
    return { reminded: true };
  }

  async refreshOpenForProperties(propertyIds: string[]) {
    if (!propertyIds.length) return;
    const rows = await this.obligations.find({ where: { propertyId: In(propertyIds) } });
    for (const row of rows) {
      if (row.status !== RentStatus.PAID) await this.refreshStatus(row.id);
    }
  }

  async refreshStatus(obligationId: string) {
    const obligation = await this.obligations.findOne({ where: { id: obligationId } });
    if (!obligation) return;
    const payments = await this.payments.find({ where: { obligationId } });
    const proofs = await this.proofs.find({ where: { obligationId } });
    const property = await this.properties.findOne({ where: { id: obligation.propertyId } });
    const schedule = await this.schedules.findOne({ where: { tenancyId: obligation.tenancyId } });
    const confirmedAmount = confirmedIncome(payments, obligation.currencyCode);
    const status = deriveRentStatus({
      amount: obligation.amount,
      confirmedAmount,
      currency: obligation.currencyCode,
      dueDate: toIsoDate(obligation.dueDate),
      today: isoToday(property?.timezone),
      pendingProof: proofs.some((proof) => proof.status === ProofStatus.SUBMITTED),
      proofUnderReview: proofs.some((proof) => proof.status === ProofStatus.UNDER_REVIEW),
      graceDays: schedule?.graceDays ?? 0,
      dueWindowDays: dueWindowDays(schedule?.reminders),
    });
    await this.obligations.update({ id: obligationId }, { status });
  }

  async syncSchedule(tenancyId: string): Promise<RentSchedule | null> {
    const tenancy = await this.tenancies.findOne({ where: { id: tenancyId } });
    if (!tenancy || tenancy.status !== TenancyStatus.ACTIVE) return null;
    const agreement = await this.agreements.findOne({
      where: { tenancyId, status: AgreementStatus.ACTIVE },
      order: { version: 'DESC' },
    });
    const property = await this.properties.findOne({ where: { id: tenancy.propertyId } });
    const ownerSettings = await this.notifications.reminderSettings(tenancy.ownerUserId);
    const reminders = {
      enabled: true,
      daysBefore: ownerSettings.daysBefore,
      onDueDate: ownerSettings.onDueDate,
      daysAfter: ownerSettings.daysAfter,
    };
    let schedule = await this.schedules.findOne({ where: { tenancyId } });
    const amount = agreement?.monthlyRent || tenancy.monthlyRent || '0.00';
    const currency = agreement?.currencyCode || tenancy.currencyCode;
    const dueDay = agreement?.rentDueDay || 1;
    const startDate = toIsoDate(agreement?.startDate || tenancy.startDate);
    const endDate = agreement?.expiryDate || tenancy.endDate || null;
    if (!schedule) {
      schedule = await this.schedules.save(this.schedules.create({
        tenancyId,
        propertyId: tenancy.propertyId,
        agreementId: agreement?.id ?? null,
        amount,
        currencyCode: currency,
        dueDay,
        startDate,
        endDate,
        graceDays: 0,
        reminders: reminders || DEFAULT_REMINDERS,
        agreementAmount: amount,
        agreementDueDay: dueDay,
      }));
    } else {
      const agreementChanged = schedule.agreementAmount !== amount
        || schedule.agreementDueDay !== dueDay
        || schedule.currencyCode !== currency;
      schedule.startDate = startDate;
      schedule.endDate = endDate;
      schedule.agreementId = agreement?.id ?? schedule.agreementId;
      if (agreementChanged) {
        schedule.amount = amount;
        schedule.currencyCode = currency;
        schedule.dueDay = dueDay;
        schedule.agreementAmount = amount;
        schedule.agreementDueDay = dueDay;
        await this.applyFutureAmounts(schedule, property?.timezone);
      }
      schedule = await this.schedules.save(schedule);
    }
    await this.ensureHorizon(schedule, tenancy, property?.timezone);
    return schedule;
  }

  async applyFutureAmounts(schedule: RentSchedule, timeZone?: string | null) {
    const today = isoToday(timeZone);
    const [year, month] = today.split('-').map(Number);
    const rows = await this.obligations.find({ where: { tenancyId: schedule.tenancyId } });
    for (const row of rows) {
      const later = row.periodYear > year || (row.periodYear === year && row.periodMonth > month);
      if (!later) continue;
      if (row.status === RentStatus.PAID || row.status === RentStatus.PARTIAL) continue;
      const payments = await this.payments.find({ where: { obligationId: row.id, status: LedgerStatus.CONFIRMED } });
      if (payments.length) continue;
      row.amount = schedule.amount;
      row.currencyCode = schedule.currencyCode;
      row.dueDate = dueDateFor(row.periodYear, row.periodMonth, schedule.dueDay);
      await this.obligations.save(row);
      await this.refreshStatus(row.id);
    }
  }

  private async withTotals(obligation: RentObligation) {
    const payments = await this.payments.find({ where: { obligationId: obligation.id }, order: { createdAt: 'ASC' } });
    const proofs = await this.proofs.find({ where: { obligationId: obligation.id } });
    const confirmedAmount = confirmedIncome(payments, obligation.currencyCode);
    const { remaining, overpaid } = clampRemaining(obligation.amount, confirmedAmount, obligation.currencyCode);
    return {
      ...obligation,
      confirmedAmount,
      remaining,
      overpaid,
      transactions: payments.map((payment) => ({
        id: payment.id,
        amount: payment.amount,
        method: payment.method,
        reference: payment.reference,
        status: payment.status,
        dueDate: obligation.dueDate,
        paidDate: payment.paidAt,
        reviewNotes: payment.reviewNotes,
        proof: proofs.find((proof) => proof.paymentId === payment.id) || null,
      })),
    };
  }

  private async ownedTenancy(userId: string, role: PortalRole | null, tenancyId: string, permission: 'RENT_APPROVE' | 'RENT_VIEW') {
    const tenancy = await this.tenancies.findOne({ where: { id: tenancyId } });
    if (!tenancy) throw new NotFoundException('Tenancy was not found');
    await this.access.assertPermission(userId, role, tenancy.propertyId, permission, tenancy.id);
    return tenancy;
  }

  private async ensureHorizon(schedule: RentSchedule, tenancy: Tenancy, timeZone?: string | null) {
    const today = isoToday(timeZone);
    const [year, month] = today.split('-').map(Number);
    for (const delta of [0, 1]) {
      const shifted = shiftMonth(year, month, delta);
      await this.ensureMonth(schedule, tenancy, shifted.year, shifted.month);
    }
  }

  private async ensureMonth(schedule: RentSchedule, tenancy: Tenancy, year: number, month: number) {
    const bounds = monthBounds(year, month);
    const end = toIsoDate(schedule.endDate || tenancy.endDate || bounds.end);
    if (bounds.start > end) return;
    if (bounds.end < toIsoDate(schedule.startDate)) return;
    const existing = await this.obligations.findOne({
      where: { tenancyId: schedule.tenancyId, periodYear: year, periodMonth: month },
    });
    if (existing) return;
    const agreement = schedule.agreementId
      ? await this.agreements.findOne({ where: { id: schedule.agreementId } })
      : await this.agreements.findOne({ where: { tenancyId: schedule.tenancyId, status: AgreementStatus.ACTIVE } });
    if (!agreement) return;
    const created = await this.obligations.save(this.obligations.create({
      tenancyId: schedule.tenancyId,
      agreementId: agreement.id,
      propertyId: schedule.propertyId,
      periodYear: year,
      periodMonth: month,
      dueDate: dueDateFor(year, month, schedule.dueDay),
      amount: schedule.amount,
      currencyCode: schedule.currencyCode,
      status: RentStatus.UPCOMING,
    }));
    await this.refreshStatus(created.id);
    await this.audit.record({
      actorType: 'SYSTEM',
      action: 'rent.record_created',
      entityType: 'rent_obligation',
      entityId: created.id,
      propertyId: schedule.propertyId,
      tenancyId: schedule.tenancyId,
    });
  }

  private async scan() {
    const active = await this.tenancies.find({ where: { status: TenancyStatus.ACTIVE } });
    for (const tenancy of active) {
      await this.syncSchedule(tenancy.id);
    }
    const rows = await this.obligations.find();
    for (const row of rows) {
      await this.refreshStatus(row.id);
      const current = await this.obligations.findOne({ where: { id: row.id } });
      if (!current || current.status === RentStatus.PAID) continue;
      const tenancy = await this.tenancies.findOne({ where: { id: current.tenancyId } });
      if (!tenancy?.tenantUserId) continue;
      const property = await this.properties.findOne({ where: { id: current.propertyId } });
      const schedule = await this.schedules.findOne({ where: { tenancyId: current.tenancyId } });
      const zonedToday = isoToday(property?.timezone);
      if (schedule?.reminders?.enabled) {
        await this.sendScheduledReminder(current, tenancy, schedule, zonedToday);
      } else {
        const preference = await this.notifications.preferencesFor(tenancy.tenantUserId);
        const days = preference?.rentReminderDays ?? 3;
        const auto = preference?.autoRemind ?? true;
        const target = toIsoDate(new Date(Date.now() + days * 86400000));
        if (auto && toIsoDate(current.dueDate) === target) {
          await this.notifications.notify({
            userId: tenancy.tenantUserId,
            type: 'rent.reminder',
            title: 'Upcoming rent',
            body: `Rent is due on ${toIsoDate(current.dueDate)}.`,
            data: { rentRecordId: current.id },
            dedupeParts: ['auto', current.id, toIsoDate(current.dueDate)],
          });
        }
      }
      if (toIsoDate(current.dueDate) < zonedToday) {
        await this.notifications.notify({
          userId: tenancy.ownerUserId,
          type: 'rent.overdue',
          title: 'Rent overdue',
          body: `Rent due ${toIsoDate(current.dueDate)} is still open.`,
          data: { rentRecordId: current.id },
          dedupeParts: ['overdue', current.id, zonedToday.slice(0, 7)],
        });
      }
    }
    const tomorrow = this.jobs.nextDay();
    await this.jobs.enqueue('rent.scan', {}, {
      runAt: tomorrow,
      dedupeKey: buildDedupeKey('rent.scan', [toIsoDate(tomorrow)]),
    });
  }

  private async sendScheduledReminder(
    record: RentObligation,
    tenancy: Tenancy,
    schedule: RentSchedule,
    today: string,
  ) {
    const due = toIsoDate(record.dueDate);
    const before = isoDaysBetween(today, due);
    const after = isoDaysBetween(due, today);
    const reminders = schedule.reminders || DEFAULT_REMINDERS;
    const matches = (before > 0 && reminders.daysBefore.includes(before))
      || (before === 0 && reminders.onDueDate)
      || (after > 0 && reminders.daysAfter.includes(after));
    if (!matches) return;
    const recipients = new Set<string>();
    if (tenancy.tenantUserId) recipients.add(tenancy.tenantUserId);
    const links = await this.assignmentLinks.find({ where: { propertyId: record.propertyId } });
    if (links.length) {
      const assignments = await this.assignments.find({
        where: { id: In(links.map((link) => link.assignmentId)), status: AssignmentStatus.ACTIVE },
      });
      for (const assignment of assignments) {
        if (!assignment.managerUserId) continue;
        if (assignment.tenancyId && assignment.tenancyId !== tenancy.id) continue;
        const granted = assignment.permissions.includes('RENT')
          || assignmentGrants(assignment.permissions, Permission.RENT_VIEW);
        if (granted) recipients.add(assignment.managerUserId);
      }
    }
    const body = before > 0
      ? `Rent of ${record.amount} ${record.currencyCode} is due on ${due}.`
      : after > 0
        ? `Rent of ${record.amount} ${record.currencyCode} was due on ${due}.`
        : `Rent of ${record.amount} ${record.currencyCode} is due today.`;
    for (const userId of recipients) {
      await this.notifications.notify({
        userId,
        type: 'rent.reminder',
        title: 'Rent reminder',
        body,
        data: { rentRecordId: record.id },
        dedupeParts: ['schedule', record.id, today],
      });
    }
    await this.audit.record({
      actorType: 'SYSTEM',
      action: 'rent.reminder_sent',
      entityType: 'rent_obligation',
      entityId: record.id,
      propertyId: record.propertyId,
      tenancyId: record.tenancyId,
      metadata: { automatic: true, channel: 'email' },
    });
  }
}
