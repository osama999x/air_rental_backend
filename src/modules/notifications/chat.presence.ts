import { Injectable } from '@nestjs/common';
import { Namespace } from 'socket.io';

type Viewer = { userId: string; rooms: Set<string> };

@Injectable()
export class ChatPresence {
  private server: Namespace | null = null;
  private readonly sockets = new Map<string, Viewer>();

  attach(server: Namespace) {
    this.server = server;
  }

  track(socketId: string, userId: string, rooms: string[]) {
    this.sockets.set(socketId, { userId, rooms: new Set(rooms) });
  }

  untrack(socketId: string) {
    this.sockets.delete(socketId);
  }

  inRoom(chatId: string, userId: string) {
    for (const viewer of this.sockets.values()) {
      if (viewer.userId === userId && viewer.rooms.has(chatId)) return true;
    }
    return false;
  }

  emitMessage(chatId: string, message: unknown) {
    this.server?.to(chatId).emit('message.created', message);
  }

  emitRead(chatId: string, payload: unknown) {
    this.server?.to(chatId).emit('chat.read', payload);
  }
}
