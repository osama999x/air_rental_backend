import { OnGatewayConnection, OnGatewayDisconnect, OnGatewayInit, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { Namespace, Socket } from 'socket.io';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { JwtCustomService } from '../../common/providers/jwt.service';
import { PortalRole, UserStatus } from '../../common/enums';
import { User } from '../../database/entities';
import { ChatPresence } from '../notifications/chat.presence';
import { ChatsService } from './chats.service';

@WebSocketGateway({
  namespace: '/chat',
  path: '/socket.io',
  cors: { origin: true },
  transports: ['websocket'],
})
export class ChatGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer() server: Namespace;

  constructor(
    private readonly jwt: JwtCustomService,
    private readonly chats: ChatsService,
    private readonly presence: ChatPresence,
    @InjectRepository(User) private readonly users: Repository<User>,
  ) {}

  afterInit(server: Namespace) {
    this.presence.attach(server);
    server.use(async (socket, next) => {
      try {
        const token = String(socket.handshake.auth?.token || '').replace(/^Bearer\s+/i, '').trim();
        const portalRole = String(socket.handshake.auth?.portalRole || '');
        if (!token) throw new Error('unauthorized');
        if (portalRole !== PortalRole.OWNER && portalRole !== PortalRole.TENANT && portalRole !== PortalRole.MANAGER) {
          throw new Error('unauthorized');
        }
        const payload = await this.jwt.verifyAccess(token);
        if (payload.aud && payload.aud !== 'user') throw new Error('unauthorized');
        const user = await this.users.findOne({ where: { id: payload.sub } });
        if (!user || user.status === UserStatus.SUSPENDED || user.status === UserStatus.DEACTIVATED) {
          throw new Error('unauthorized');
        }
        socket.data.userId = user.id;
        socket.data.portalRole = portalRole;
        next();
      } catch {
        next(new Error('unauthorized'));
      }
    });
  }

  async handleConnection(client: Socket) {
    const userId = String(client.data.userId || '');
    const role = client.data.portalRole as PortalRole;
    if (!userId || !role) {
      client.disconnect(true);
      return;
    }
    const rooms = await this.chats.roomIds(userId, role);
    for (const room of rooms) client.join(room);
    this.presence.track(client.id, userId, rooms);
  }

  handleDisconnect(client: Socket) {
    this.presence.untrack(client.id);
  }
}
