import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Response } from 'express';
import { ActiveRole, CurrentUser } from '../../common/decorators';
import { PageQueryDto } from '../../common/dto/page-query.dto';
import { ResponseDto } from '../../common/dto/response';
import { PortalRole } from '../../common/enums';
import { User } from '../../database/entities';
import { RentPortalService } from './rent.portal.service';

class RemindersDto {
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsArray() @IsInt({ each: true }) @Min(0, { each: true }) @Max(28, { each: true }) daysBefore?: number[];
  @IsOptional() @IsBoolean() onDueDate?: boolean;
  @IsOptional() @IsArray() @IsInt({ each: true }) @Min(0, { each: true }) @Max(90, { each: true }) daysAfter?: number[];
}

class SchedulePatchDto {
  @IsOptional() @IsString() amount?: string;
  @IsOptional() @IsString() @MaxLength(3) currencyCode?: string;
  @IsOptional() @IsInt() @Min(1) @Max(28) dueDay?: number;
  @IsOptional() @IsInt() @Min(0) @Max(28) graceDays?: number;
  @IsOptional() @ValidateNested() @Type(() => RemindersDto) reminders?: RemindersDto;
}

class RecordQuery extends PageQueryDto {
  @IsOptional() @IsUUID() tenancyId?: string;
  @IsOptional() @IsUUID() propertyId?: string;
  @IsOptional() @IsString() status?: string;
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
  @IsOptional() @IsString() sort?: string;
}

class RecordPatchDto {
  @IsOptional() @IsString() amountDue?: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

class RemindDto {
  @IsOptional() @IsString() @MaxLength(500) message?: string;
}

class PaymentFieldsDto {
  @IsString() amount: string;
  @IsDateString() paidOn: string;
  @IsString() @MaxLength(40) method: string;
  @IsOptional() @IsString() @MaxLength(80) reference?: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

class ApproveDto {
  @IsOptional() @IsString() approvedAmount?: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

class RejectDto {
  @IsString() @MaxLength(200) reason: string;
}

class PaymentQuery extends PageQueryDto {
  @IsOptional() @IsUUID() propertyId?: string;
  @IsOptional() @IsUUID() tenancyId?: string;
  @IsOptional() @IsString() status?: string;
}

class ReceiptQuery extends PageQueryDto {
  @IsOptional() @IsUUID() tenancyId?: string;
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
}

class SummaryQuery {
  @IsOptional() @IsString() month?: string;
}

class StatementQuery {
  @IsDateString() from: string;
  @IsDateString() to: string;
  @IsOptional() @IsUUID() propertyId?: string;
  @IsOptional() @IsUUID() tenancyId?: string;
  @IsOptional() @IsString() format?: string;
}

@ApiTags('Rent')
@ApiBearerAuth()
@Controller()
export class RentPortalController {
  constructor(private readonly portal: RentPortalService) {}

  @Get('tenancies/:id/rent-schedule')
  async schedule(@CurrentUser() user: User, @ActiveRole() role: PortalRole, @Param('id') id: string) {
    return new ResponseDto('Rent schedule', await this.portal.schedule(user.id, role, id));
  }

  @Patch('tenancies/:id/rent-schedule')
  async updateSchedule(
    @CurrentUser() user: User,
    @ActiveRole() role: PortalRole,
    @Param('id') id: string,
    @Body() dto: SchedulePatchDto,
  ) {
    return new ResponseDto('Rent schedule updated', await this.portal.updateSchedule(user.id, role, id, dto));
  }

  @Post('tenancies/:id/rent-records/generate')
  async generate(@CurrentUser() user: User, @ActiveRole() role: PortalRole, @Param('id') id: string) {
    return new ResponseDto('Rent records', await this.portal.generate(user.id, role, id));
  }

  @Get('rent/records')
  async records(@CurrentUser() user: User, @ActiveRole() role: PortalRole, @Query() query: RecordQuery) {
    return new ResponseDto('Rent records', await this.portal.records(user.id, role, query));
  }

  @Get('rent/records/:id/timeline')
  async timeline(@CurrentUser() user: User, @ActiveRole() role: PortalRole, @Param('id') id: string) {
    return new ResponseDto('Rent timeline', await this.portal.timeline(user.id, role, id));
  }

  @Post('rent/records/:id/reminders')
  async remind(
    @CurrentUser() user: User,
    @ActiveRole() role: PortalRole,
    @Param('id') id: string,
    @Body() dto: RemindDto,
  ) {
    return new ResponseDto('Reminder sent', await this.portal.remind(user.id, role, id, dto.message));
  }

  @Patch('rent/records/:id')
  async updateRecord(
    @CurrentUser() user: User,
    @ActiveRole() role: PortalRole,
    @Param('id') id: string,
    @Body() dto: RecordPatchDto,
  ) {
    return new ResponseDto('Rent record updated', await this.portal.updateRecord(user.id, role, id, dto));
  }

  @Get('rent/records/:id')
  async record(@CurrentUser() user: User, @ActiveRole() role: PortalRole, @Param('id') id: string) {
    return new ResponseDto('Rent record', await this.portal.record(user.id, role, id));
  }

  @Post('rent/records/:id/payments')
  @UseInterceptors(FileInterceptor('file'))
  async pay(
    @CurrentUser() user: User,
    @ActiveRole() role: PortalRole,
    @Param('id') id: string,
    @Body() dto: PaymentFieldsDto,
    @UploadedFile() file: Express.Multer.File,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return new ResponseDto('Payment saved', await this.portal.submitPayment(user.id, role, id, dto, file, idempotencyKey));
  }

  @Post('rent/proofs/extract')
  @UseInterceptors(FileInterceptor('file'))
  async extract(@UploadedFile() file: Express.Multer.File) {
    return new ResponseDto('Receipt read', await this.portal.extract(file));
  }

  @Get('rent/payments')
  async payments(@CurrentUser() user: User, @ActiveRole() role: PortalRole, @Query() query: PaymentQuery) {
    return new ResponseDto('Rent payments', await this.portal.listPayments(user.id, role, query));
  }

  @Get('rent/payments/:id/download')
  download(@CurrentUser() user: User, @ActiveRole() role: PortalRole, @Param('id') id: string) {
    return this.portal.downloadPayment(user.id, role, id);
  }

  @Post('rent/payments/:id/start-review')
  async startReview(@CurrentUser() user: User, @ActiveRole() role: PortalRole, @Param('id') id: string) {
    return new ResponseDto('Review started', await this.portal.startReview(user.id, role, id));
  }

  @Post('rent/payments/:id/approve')
  async approve(
    @CurrentUser() user: User,
    @ActiveRole() role: PortalRole,
    @Param('id') id: string,
    @Body() dto: ApproveDto,
  ) {
    return new ResponseDto('Payment approved', await this.portal.approve(user.id, role, id, dto));
  }

  @Post('rent/payments/:id/reject')
  async reject(
    @CurrentUser() user: User,
    @ActiveRole() role: PortalRole,
    @Param('id') id: string,
    @Body() dto: RejectDto,
  ) {
    return new ResponseDto('Payment rejected', await this.portal.reject(user.id, role, id, dto.reason));
  }

  @Delete('rent/payments/:id')
  async withdraw(@CurrentUser() user: User, @ActiveRole() role: PortalRole, @Param('id') id: string) {
    return new ResponseDto('Payment withdrawn', await this.portal.withdraw(user.id, role, id));
  }

  @Get('rent/receipts')
  async receipts(@CurrentUser() user: User, @ActiveRole() role: PortalRole, @Query() query: ReceiptQuery) {
    return new ResponseDto('Receipts', await this.portal.receipts(user.id, role, query));
  }

  @Get('rent/receipts/:id/download')
  async receipt(
    @CurrentUser() user: User,
    @ActiveRole() role: PortalRole,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const file = await this.portal.downloadReceipt(user.id, role, id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    return file.bytes;
  }

  @Get('rent/summary')
  async summary(@CurrentUser() user: User, @ActiveRole() role: PortalRole, @Query() query: SummaryQuery) {
    return new ResponseDto('Rent summary', await this.portal.summary(user.id, role, query.month));
  }

  @Get('rent/statement/export')
  async exportStatement(
    @CurrentUser() user: User,
    @ActiveRole() role: PortalRole,
    @Query() query: StatementQuery,
    @Res({ passthrough: true }) res: Response,
  ) {
    const file = await this.portal.exportStatement(user.id, role, query);
    res.setHeader('Content-Type', file.type);
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    return file.body;
  }

  @Get('rent/statement')
  async statement(@CurrentUser() user: User, @ActiveRole() role: PortalRole, @Query() query: StatementQuery) {
    return new ResponseDto('Rent statement', await this.portal.statement(user.id, role, query));
  }
}
