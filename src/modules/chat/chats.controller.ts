import { Body, Controller, Get, Param, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { ActiveRole, CurrentUser } from '../../common/decorators';
import { ResponseDto } from '../../common/dto/response';
import { PortalRole } from '../../common/enums';
import { User } from '../../database/entities';
import { ChatsService } from './chats.service';

class SendChatDto {
  @IsOptional() @IsString() @MaxLength(80)
  clientId?: string;

  @IsOptional() @IsString() @MaxLength(4000)
  text?: string;
}

class ReadChatDto {
  @IsUUID()
  upToMessageId: string;
}

@ApiTags('Chats')
@ApiBearerAuth()
@Controller('chats')
export class ChatsController {
  constructor(private readonly chats: ChatsService) {}

  @Get()
  async list(@CurrentUser() user: User, @ActiveRole() role: PortalRole) {
    return new ResponseDto('Chats loaded', await this.chats.list(user.id, role));
  }

  @Get('messages/:messageId/attachment')
  attachment(
    @CurrentUser() user: User,
    @ActiveRole() role: PortalRole,
    @Param('messageId') messageId: string,
  ) {
    return this.chats.attachment(user.id, role, messageId);
  }

  @Get(':id')
  async get(@CurrentUser() user: User, @ActiveRole() role: PortalRole, @Param('id') id: string) {
    return new ResponseDto('Chat loaded', await this.chats.get(user.id, role, id));
  }

  @Get(':id/messages')
  async messages(
    @CurrentUser() user: User,
    @ActiveRole() role: PortalRole,
    @Param('id') id: string,
    @Query('limit') limit?: string,
    @Query('before') before?: string,
  ) {
    return new ResponseDto('Messages loaded', await this.chats.listMessages(user.id, role, id, Number(limit) || 30, before));
  }

  @Post(':id/messages')
  @ApiConsumes('application/json', 'multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 26 * 1024 * 1024 } }))
  async send(
    @CurrentUser() user: User,
    @ActiveRole() role: PortalRole,
    @Param('id') id: string,
    @Body() dto: SendChatDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return new ResponseDto('Message sent', await this.chats.send(user.id, role, id, { ...dto, file }));
  }

  @Post(':id/read')
  async read(
    @CurrentUser() user: User,
    @ActiveRole() role: PortalRole,
    @Param('id') id: string,
    @Body() dto: ReadChatDto,
  ) {
    return new ResponseDto('Chat marked read', await this.chats.read(user.id, role, id, dto.upToMessageId));
  }
}
