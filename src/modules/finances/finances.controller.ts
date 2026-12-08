import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import { IsDateString, IsOptional, IsString, IsUUID } from 'class-validator';
import { ActiveRole, CurrentUser } from '../../common/decorators';
import { ResponseDto } from '../../common/dto/response';
import { PortalRole } from '../../common/enums';
import { User } from '../../database/entities';
import { FinancesService } from './finances.service';

class UpdateExpenseDto {
  @IsOptional() @IsString() category?: string;
  @IsOptional() @IsString() amount?: string;
  @IsOptional() @IsDateString() incurredOn?: string;
  @IsOptional() @IsString() description?: string;
}

class ExpenseDto {
  @IsUUID() propertyId: string;
  @IsString() category: string;
  @IsString() amount: string;
  @IsString() currencyCode: string;
  @IsDateString() incurredOn: string;
  @IsOptional() @IsString() description?: string;
}

@ApiTags('Finances')
@ApiBearerAuth()
@Controller('finances')
export class FinancesController {
  constructor(private readonly finances: FinancesService) {}

  @Get('properties/:propertyId')
  @ApiQuery({ name: 'from', required: false, example: '2026-01-01' })
  @ApiQuery({ name: 'to', required: false, example: '2026-12-31' })
  async summary(
    @CurrentUser() user: User,
    @ActiveRole() role: PortalRole,
    @Param('propertyId') propertyId: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return new ResponseDto('Property financial summary', await this.finances.summary(user.id, role, propertyId, from, to));
  }

  @Get('expenses')
  @ApiQuery({ name: 'propertyId', required: true, schema: { type: 'string', format: 'uuid' } })
  async expenses(@CurrentUser() user: User, @ActiveRole() role: PortalRole, @Query('propertyId') propertyId: string) {
    return new ResponseDto('Expenses', await this.finances.listExpenses(user.id, role, propertyId));
  }

  @Post('expenses')
  async expense(@CurrentUser() user: User, @ActiveRole() role: PortalRole, @Body() dto: ExpenseDto) {
    return new ResponseDto('Expense recorded', await this.finances.addExpense(user.id, role, dto));
  }

  @Patch('expenses/:id')
  async updateExpense(@CurrentUser() user: User, @ActiveRole() role: PortalRole, @Param('id') id: string, @Body() dto: UpdateExpenseDto) {
    return new ResponseDto('Expense updated', await this.finances.updateExpense(user.id, role, id, dto));
  }

  @Delete('expenses/:id')
  async removeExpense(@CurrentUser() user: User, @ActiveRole() role: PortalRole, @Param('id') id: string) {
    return new ResponseDto('Expense removed', await this.finances.removeExpense(user.id, role, id));
  }
}
