import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectModel } from '@nestjs/mongoose';
import {
  ConnectedSocket, MessageBody, OnGatewayConnection, OnGatewayDisconnect, SubscribeMessage, WebSocketGateway, WebSocketServer,
} from '@nestjs/websockets';
import { isValidObjectId } from 'mongoose';
import type { Model } from 'mongoose';
import type { Server, Socket } from 'socket.io';
import { AccountStatus, RoomVisibility, SocketEvent } from '@kickoff/shared';
import { User, type UserDocument } from '../users/schemas/user.schema.js';
import { Room, RoomParticipant, type RoomDocument, type RoomParticipantDocument } from '../rooms/schemas/room.schema.js';
import type { JwtUser } from '../../common/decorators/auth.decorators.js';

const corsOrigin = (process.env.FRONTEND_URL ?? 'http://localhost:3000').split(',').map((o) => o.trim().replace(/\/$/, ''));

/**
 * Single authenticated Socket.IO namespace. Each socket joins `user:<id>` for
 * personal notifications, `rooms:lobby` for public room list changes, and may
 * subscribe to `room:<id>` channels it is allowed to see.
 */
@WebSocketGateway({ namespace: '/realtime', cors: { origin: corsOrigin, credentials: true } })
export class RealtimeGateway implements OnGatewayConnection, OnGatewayDisconnect {
  private readonly logger = new Logger(RealtimeGateway.name);
  @WebSocketServer() server: Server;

  constructor(
    private readonly jwt: JwtService,
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    @InjectModel(Room.name) private readonly rooms: Model<RoomDocument>,
    @InjectModel(RoomParticipant.name) private readonly participants: Model<RoomParticipantDocument>,
  ) {}

  async handleConnection(socket: Socket) {
    try {
      const token = (socket.handshake.auth?.token as string) ?? '';
      const payload = await this.jwt.verifyAsync<JwtUser>(token);
      const user = await this.users.findById(payload.sub).select('status').lean();
      if (!user || user.status !== AccountStatus.ACTIVE) throw new Error('inactive');
      socket.data.userId = payload.sub;
      await socket.join([`user:${payload.sub}`, 'rooms:lobby']);
    } catch {
      socket.emit('error', { message: 'Unauthorized' });
      socket.disconnect(true);
    }
  }

  handleDisconnect(_socket: Socket) {}

  @SubscribeMessage(SocketEvent.ROOM_SUBSCRIBE)
  async subscribeRoom(@ConnectedSocket() socket: Socket, @MessageBody() roomId: string) {
    const userId = socket.data.userId as string | undefined;
    if (!userId || !isValidObjectId(roomId)) return { ok: false };
    const room = await this.rooms.findById(roomId).select('visibility owner invited').lean();
    if (!room) return { ok: false };
    const allowed =
      room.visibility === RoomVisibility.PUBLIC ||
      String(room.owner) === userId ||
      room.invited.some((u) => String(u) === userId) ||
      (await this.participants.exists({ room: roomId, user: userId }));
    if (!allowed) return { ok: false };
    await socket.join(`room:${roomId}`);
    return { ok: true };
  }

  @SubscribeMessage(SocketEvent.ROOM_UNSUBSCRIBE)
  async unsubscribeRoom(@ConnectedSocket() socket: Socket, @MessageBody() roomId: string) {
    await socket.leave(`room:${roomId}`);
    return { ok: true };
  }

  emitToUser(userId: string, event: string, payload: unknown) {
    this.server?.to(`user:${userId}`).emit(event, payload);
  }

  emitToRoom(roomId: string, event: string, payload: unknown) {
    this.server?.to(`room:${roomId}`).emit(event, payload);
  }

  emitLobby(event: string, payload: unknown) {
    this.server?.to('rooms:lobby').emit(event, payload);
  }

  async connectionCount(): Promise<number> {
    try {
      const sockets = await this.server?.fetchSockets();
      return sockets?.length ?? 0;
    } catch {
      return 0;
    }
  }
}
