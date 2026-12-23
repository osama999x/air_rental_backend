import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  ChatThread,
  Notification,
  NotificationDelivery,
  NotificationPreference,
  Property,
  PushDevice,
  RentObligation,
  Tenancy,
  User,
} from '../../database/entities';
import { ChatPresence } from './chat.presence';
import { DevicesController } from './devices.controller';
import { DevicesService } from './devices.service';
import { MailService } from './mail.service';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import { PushService } from './push.service';

@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([
      Notification,
      NotificationPreference,
      NotificationDelivery,
      PushDevice,
      User,
      ChatThread,
      Tenancy,
      Property,
      RentObligation,
    ]),
  ],
  controllers: [NotificationsController, DevicesController],
  providers: [NotificationsService, MailService, PushService, DevicesService, ChatPresence],
  exports: [NotificationsService, MailService, ChatPresence, PushService],
})
export class NotificationsModule {}
