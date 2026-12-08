import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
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
  User,
} from '../../database/entities';
import { RentController } from './rent.controller';
import { RentPortalController } from './rent.portal.controller';
import { RentPortalService } from './rent.portal.service';
import { RentService } from './rent.service';

@Module({
  imports: [TypeOrmModule.forFeature([
    RentObligation,
    RentPayment,
    RentPaymentProof,
    RentSchedule,
    Tenancy,
    TenancyAgreement,
    Property,
    User,
    ManagerAssignment,
    ManagerAssignmentProperty,
  ])],
  controllers: [RentController, RentPortalController],
  providers: [RentService, RentPortalService],
  exports: [RentService],
})
export class RentModule {}
