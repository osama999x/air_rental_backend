import { Body, Controller, Delete, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsIn, IsString, MaxLength, MinLength } from 'class-validator';
import { CurrentUser } from '../../common/decorators';
import { ResponseDto } from '../../common/dto/response';
import { User } from '../../database/entities';
import { DevicesService } from './devices.service';

class DeviceDto {
  @IsString() @MinLength(8) @MaxLength(4096)
  token: string;

  @IsIn(['ANDROID', 'IOS', 'WEB'])
  platform: 'ANDROID' | 'IOS' | 'WEB';
}

@ApiTags('Devices')
@ApiBearerAuth()
@Controller('devices')
export class DevicesController {
  constructor(private readonly devices: DevicesService) {}

  @Post()
  async register(@CurrentUser() user: User, @Body() dto: DeviceDto) {
    return new ResponseDto('Device registered', await this.devices.register(user.id, dto.token, dto.platform));
  }

  @Delete(':token')
  async remove(@CurrentUser() user: User, @Param('token') token: string) {
    return new ResponseDto('Device removed', await this.devices.remove(user.id, token));
  }
}
