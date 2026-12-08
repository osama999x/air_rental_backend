import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, In, Repository, SelectQueryBuilder } from 'typeorm';
import { AuditLog } from '../../database/entities';

export interface AuditInput {
  actorUserId?: string | null;
  actorAdminId?: string | null;
  actorType: 'USER' | 'ADMIN' | 'SYSTEM';
  activeRole?: string | null;
  action: string;
  entityType: string;
  entityId: string;
  propertyId?: string | null;
  tenancyId?: string | null;
  outcome?: 'SUCCESS' | 'FAILURE';
  requestId?: string | null;
  metadata?: Record<string, string | number | boolean | null> | null;
  ipAddress?: string | null;
}

@Injectable()
export class AuditService {
  constructor(
    @InjectRepository(AuditLog) private readonly logs: Repository<AuditLog>,
  ) {}

  async forEntity(entityId: string) {
    return this.logs.find({ where: { entityId }, order: { createdAt: 'ASC' } });
  }

  async listForProperty(propertyId: string) {
    const rows = await this.logs.find({
      where: { propertyId },
      order: { createdAt: 'DESC' },
      take: 100,
    });
    return rows.map((row) => ({
      id: row.id,
      action: row.action,
      entityType: row.entityType,
      entityId: row.entityId,
      activeRole: row.activeRole,
      outcome: row.outcome,
      tenancyId: row.tenancyId,
      createdAt: row.createdAt,
    }));
  }

  async findActivity(input: {
    actorUserId?: string;
    propertyIds: string[];
    assignmentIds: string[];
    propertyId?: string;
    assignmentId?: string;
    limit: number;
    offset: number;
  }): Promise<{ rows: AuditLog[]; total: number }> {
    const query = this.logs.createQueryBuilder('log');
    if (input.actorUserId) {
      query.where('log.actorUserId = :actorUserId', { actorUserId: input.actorUserId });
    } else {
      this.whereAssignmentScope(query, input.propertyIds, input.assignmentIds);
    }
    if (input.propertyId) query.andWhere('log.propertyId = :propertyId', { propertyId: input.propertyId });
    if (input.assignmentId) {
      query.andWhere(new Brackets((clause) => {
        clause.where(`log.entityType = 'manager_assignment' AND log.entityId = :assignmentId`, { assignmentId: input.assignmentId });
        if (input.propertyIds.length) clause.orWhere('log.propertyId IN (:...propertyIds)', { propertyIds: input.propertyIds });
      }));
    }
    const total = await query.clone().getCount();
    const rows = await query.orderBy('log.createdAt', 'DESC').skip(input.offset).take(input.limit).getMany();
    return { rows, total };
  }

  private whereAssignmentScope(query: SelectQueryBuilder<AuditLog>, propertyIds: string[], assignmentIds: string[]) {
    query.where(new Brackets((clause) => {
      let scoped = false;
      if (assignmentIds.length) {
        clause.where(`log.entityType = 'manager_assignment' AND log.entityId IN (:...assignmentIds)`, { assignmentIds });
        scoped = true;
      }
      if (propertyIds.length) {
        const propertyClause = `log.propertyId IN (:...propertyIds) AND (log.activeRole = 'MANAGER' OR log.action LIKE 'agreement.%' OR log.action LIKE 'manager.%' OR log.action LIKE 'rent.%' OR log.action = 'tenancy.invited')`;
        if (scoped) clause.orWhere(propertyClause, { propertyIds });
        else clause.where(propertyClause, { propertyIds });
      }
      if (!assignmentIds.length && !propertyIds.length) clause.where('1 = 0');
    }));
  }

  async record(input: AuditInput): Promise<void> {
    await this.logs.save(
      this.logs.create({
        ...input,
        outcome: input.outcome || 'SUCCESS',
        metadata: this.scrub(input.metadata),
      }),
    );
  }

  private scrub(metadata?: AuditInput['metadata']) {
    if (!metadata) return null;
    const blocked = ['password', 'otp', 'token', 'secret', 'authorization', 'card', 'cvv'];
    return Object.fromEntries(
      Object.entries(metadata).filter(
        ([key]) => !blocked.some((word) => key.toLowerCase().includes(word)),
      ),
    );
  }
}
