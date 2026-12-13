import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import type { Model } from 'mongoose';
import { SocketEvent, type NotificationType } from '@kickoff/shared';
import { Notification, type NotificationDocument } from './schemas/notification.schema.js';
import { User, type UserDocument } from '../users/schemas/user.schema.js';
import { RealtimeGateway } from './realtime.gateway.js';
import { MailService } from './mail.service.js';
import { paginate } from '../../common/utils/pagination.js';

export interface NotifyInput {
  user: string | Types.ObjectId;
  type: NotificationType;
  title: string;
  body?: string;
  link?: string;
  actor?: string | Types.ObjectId;
  data?: Record<string, unknown>;
  /** Also send an email (for important events). */
  email?: boolean;
  /** Site the email link opens (defaults to the main site, the first FRONTEND_URL). */
  emailLinkBase?: string;
}

@Injectable()
export class NotificationsService {
  constructor(
    @InjectModel(Notification.name) private readonly model: Model<NotificationDocument>,
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    private readonly realtime: RealtimeGateway,
    private readonly mail: MailService,
  ) {}

  async notify(input: NotifyInput) {
    const doc = await this.model.create({
      user: input.user,
      type: input.type,
      title: input.title,
      body: input.body ?? '',
      link: input.link,
      actor: input.actor,
      data: input.data,
      emailStatus: input.email ? 'pending' : undefined,
    });
    const plain = doc.toObject();
    this.realtime.emitToUser(String(input.user), SocketEvent.NOTIFICATION, plain);
    if (input.email) {
      const u = await this.users.findById(input.user).select('email isHost').lean();
      if (u?.email && !u.isHost) {
        const base = input.emailLinkBase ?? (process.env.FRONTEND_URL ?? 'http://localhost:3000').split(',')[0].trim();
        const link = input.link ? `\n\nOpen: ${base.replace(/\/$/, '')}${input.link}` : '';
        // Sent in the background; the delivery result is stored on the notification for admins to inspect.
        void this.mail.send(u.email, input.title, `${input.body ?? ''}${link}`).then((r) =>
          this.model.updateOne({ _id: doc._id }, { $set: { emailStatus: r.status, emailError: r.error, emailedAt: new Date() } }).catch(() => undefined),
        );
      } else {
        await this.model.updateOne({ _id: doc._id }, { $set: { emailStatus: 'skipped', emailError: 'No email address for this account' } });
      }
    }
    return plain;
  }

  async notifyMany(users: (string | Types.ObjectId)[], input: Omit<NotifyInput, 'user'>) {
    const unique = [...new Set(users.map(String))];
    await Promise.all(unique.map((u) => this.notify({ ...input, user: u })));
  }

  list(userId: string, page: number, limit: number, unreadOnly = false) {
    const filter: Record<string, unknown> = { user: new Types.ObjectId(userId) };
    if (unreadOnly) filter.read = false;
    return paginate(this.model, filter, { page, limit }, {
      populate: { path: 'actor', select: 'username' },
    });
  }

  unreadCount(userId: string) {
    return this.model.countDocuments({ user: new Types.ObjectId(userId), read: false });
  }

  async markRead(userId: string, id: string) {
    const res = await this.model.updateOne({ _id: id, user: userId }, { $set: { read: true } });
    if (!res.matchedCount) throw new NotFoundException('Notification not found');
    return { ok: true };
  }

  async markAllRead(userId: string) {
    const res = await this.model.updateMany({ user: userId, read: false }, { $set: { read: true } });
    return { updated: res.modifiedCount };
  }

  async remove(userId: string, id: string) {
    const res = await this.model.deleteOne({ _id: id, user: userId });
    if (!res.deletedCount) throw new NotFoundException('Notification not found');
    return { ok: true };
  }
}
