import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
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
import { ChatController } from './chat.controller';
import { ChatGateway } from './chat.gateway';
import { ChatService } from './chat.service';
import { ChatsController } from './chats.controller';
import { ChatsService } from './chats.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      ChatThread,
      ChatParticipant,
      ChatMessage,
      ChatAttachment,
      MessageReadReceipt,
      Tenancy,
      Property,
      User,
      ManagerAssignment,
      ManagerAssignmentProperty,
    ]),
  ],
  controllers: [ChatController, ChatsController],
  providers: [ChatService, ChatsService, ChatGateway],
  exports: [ChatService, ChatsService],
})
export class ChatModule {}
