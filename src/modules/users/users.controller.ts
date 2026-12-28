import { Body, Controller, ForbiddenException, Get, Headers, Patch, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsEnum, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, Min, ValidateNested } from 'class-validator';
import { ActiveRole, CurrentUser } from '../../common/decorators';
import { ResponseDto } from '../../common/dto/response';
import { AccountCategory, PortalRole } from '../../common/enums';
import { User } from '../../database/entities';
import { AuthService } from '../auth/auth.service';
import { NotificationsService } from '../notifications/notifications.service';
import { UsersService } from './users.service';

class UpdateMeDto {
  @ApiPropertyOptional({ example: 'Ayesha' })
  @IsOptional() @IsString() @Length(1, 120) firstName?: string;

  @ApiPropertyOptional({ example: 'Khan' })
  @IsOptional() @IsString() @Length(1, 120) lastName?: string;

  @ApiPropertyOptional({ example: '+923001234567' })
  @IsOptional() @IsString() @Length(0, 32) phone?: string;

  @ApiPropertyOptional({ example: 'en' })
  @IsOptional() @IsString() @Length(2, 12) preferredLanguage?: string;

  @ApiPropertyOptional({ example: 'Asia/Karachi' })
  @IsOptional() @IsString() @Length(1, 64) timezone?: string;

  @ApiPropertyOptional({ enum: AccountCategory })
  @IsOptional() @IsEnum(AccountCategory) category?: AccountCategory;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional() @IsUUID() organizationId?: string;

  @ApiPropertyOptional({ example: 'Ayesha Khan' })
  @IsOptional() @IsString() @Length(1, 180) displayName?: string;

  @ApiPropertyOptional()
  @IsOptional() @IsString() @Length(0, 255) currentAddress?: string;

  @ApiPropertyOptional()
  @IsOptional() @IsString() @Length(0, 120) emergencyContactName?: string;

  @ApiPropertyOptional()
  @IsOptional() @IsString() @Length(0, 32) emergencyContactPhone?: string;
  @IsOptional() @IsString() @Length(0, 80) emergencyContactRelationship?: string;

  @ApiPropertyOptional({ type: 'string', format: 'binary', description: 'Profile photo. JPEG, PNG, or WebP.' })
  @IsOptional() file?: string;

  @ApiPropertyOptional({ description: 'Base64 image, or a data URL, when file is omitted.' })
  @IsOptional() @IsString() data?: string;

  @ApiPropertyOptional({ example: 'me.jpg' })
  @IsOptional() @IsString() fileName?: string;
}

class ProfileDto {
  @IsOptional() @IsIn([AccountCategory.INDIVIDUAL, AccountCategory.BUSINESS]) category?: AccountCategory;
  @IsOptional() @IsString() organizationId?: string;
  @IsOptional() @IsString() displayName?: string;
  @IsOptional() @IsString() currentAddress?: string;
  @IsOptional() @IsString() emergencyContactName?: string;
  @IsOptional() @IsString() emergencyContactPhone?: string;
  @IsOptional() @IsString() emergencyContactRelationship?: string;
}

class ReminderChannelsDto {
  @IsOptional() @IsBoolean() email?: boolean;
  @IsOptional() @IsBoolean() push?: boolean;
}

class ReminderSettingsDto {
  @IsOptional() @IsArray() @IsInt({ each: true }) @Min(0, { each: true }) @Max(28, { each: true }) daysBefore?: number[];
  @IsOptional() @IsBoolean() onDueDate?: boolean;
  @IsOptional() @IsArray() @IsInt({ each: true }) @Min(0, { each: true }) @Max(90, { each: true }) daysAfter?: number[];
  @IsOptional() @ValidateNested() @Type(() => ReminderChannelsDto) channels?: ReminderChannelsDto;
}

class RoleDto {
  @IsIn([PortalRole.OWNER, PortalRole.TENANT, PortalRole.MANAGER])
  role: PortalRole;
}

class VerifySavedPhoneDto {
  @IsString() @Length(6, 6) code: string;
}

@ApiTags('Users')
@ApiBearerAuth()
@Controller('users')
export class UsersController {
  constructor(
    private readonly users: UsersService,
    private readonly auth: AuthService,
    private readonly notifications: NotificationsService,
  ) {}

  @Get('me/reminder-settings')
  async reminderSettings(@CurrentUser() user: User, @ActiveRole() role: PortalRole) {
    if (role !== PortalRole.OWNER) throw new ForbiddenException('Rent reminder settings are for the owner');
    return new ResponseDto('Reminder settings', await this.notifications.reminderSettings(user.id));
  }

  @Patch('me/reminder-settings')
  async updateReminderSettings(
    @CurrentUser() user: User,
    @ActiveRole() role: PortalRole,
    @Body() dto: ReminderSettingsDto,
  ) {
    if (role !== PortalRole.OWNER) throw new ForbiddenException('Rent reminder settings are for the owner');
    return new ResponseDto('Reminder settings updated', await this.notifications.updateReminderSettings(user.id, dto));
  }

  @Get('me')
  async me(@CurrentUser() user: User) {
    return new ResponseDto('Profile', await this.users.me(user.id));
  }

  @Post('me/phone/send-code')
  async sendPhoneCode(@CurrentUser() user: User, @Headers('accept-language') language?: string) {
    const sent = await this.auth.sendSavedPhoneCode(user, language);
    return new ResponseDto(sent.message, sent);
  }

  @Post('me/phone/verify')
  async verifyPhone(
    @CurrentUser() user: User,
    @Body() dto: VerifySavedPhoneDto,
    @Headers('accept-language') language?: string,
  ) {
    await this.auth.verifySavedPhoneCode(user, dto.code, language);
    return new ResponseDto('Profile', await this.users.me(user.id));
  }

  @Get('me/avatar')
  avatar(@CurrentUser() user: User) {
    return this.users.avatar(user.id);
  }

  @Patch('me')
  @ApiConsumes('multipart/form-data', 'application/json')
  @ApiBody({ type: UpdateMeDto })
  @UseInterceptors(FileInterceptor('file'))
  async update(
    @CurrentUser() user: User,
    @ActiveRole() role: PortalRole,
    @Body() dto: UpdateMeDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return new ResponseDto('Profile updated', await this.users.edit(user.id, role, dto, file));
  }

  @Patch('me/owner-profile')
  async owner(@CurrentUser() user: User, @Body() dto: ProfileDto) {
    return new ResponseDto('Owner profile updated', await this.users.updateOwner(user, dto));
  }

  @Patch('me/tenant-profile')
  async tenant(@CurrentUser() user: User, @Body() dto: ProfileDto) {
    return new ResponseDto('Tenant profile updated', await this.users.updateTenant(user, dto));
  }

  @Post('me/roles')
  async role(@CurrentUser() user: User, @Body() dto: RoleDto) {
    return new ResponseDto('Role added', await this.auth.grantRole(user, dto.role));
  }

  @Post('me/deactivate')
  async deactivate(@CurrentUser() user: User) {
    return new ResponseDto('Account deactivated', await this.auth.deactivate(user));
  }

  @Post('me/deletion-request')
  async deletion(@CurrentUser() user: User) {
    return new ResponseDto('Deletion requested', await this.auth.requestDeletion(user));
  }
}
