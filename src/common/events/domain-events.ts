import { Global, Injectable, Logger, Module } from '@nestjs/common';

export interface DomainEventMap {
  /** A match result became final (confirmed directly, by resolution, or auto-confirm). */
  'match.confirmed': { matchId: string };
  /** A payment was captured and verified for a registration. */
  'payment.captured': { transactionId: string };
  /** A registered player joined a room (owner excluded). */
  'room.joined': { roomId: string; userId: string; username: string; rejoin: boolean };
  /** The room owner started the match. */
  'room.match_started': { roomId: string; matchId: string };
  /** A room stopped being active without a played match (closed by someone or expired). */
  'room.closed': { roomId: string; reason: 'closed' | 'expired'; byUserId?: string };
  /** A player submitted a score that now awaits the other side. */
  'result.submitted': { matchId: string; resultId: string; userId: string; scoreA: number; scoreB: number };
}

type Handler<K extends keyof DomainEventMap> = (payload: DomainEventMap[K]) => Promise<void> | void;

/**
 * Minimal in-process event bus to decouple modules (e.g. results -> tournaments)
 * without circular imports. `emit` awaits all handlers so callers can rely on
 * side effects having happened; handler errors are logged, not propagated.
 */
@Injectable()
export class DomainEvents {
  private readonly logger = new Logger(DomainEvents.name);
  private readonly handlers = new Map<string, Handler<any>[]>();

  on<K extends keyof DomainEventMap>(event: K, handler: Handler<K>) {
    const list = this.handlers.get(event) ?? [];
    list.push(handler);
    this.handlers.set(event, list);
  }

  async emit<K extends keyof DomainEventMap>(event: K, payload: DomainEventMap[K]) {
    for (const h of this.handlers.get(event) ?? []) {
      try {
        await h(payload);
      } catch (err) {
        this.logger.error(`Handler for ${event} failed: ${(err as Error).stack ?? err}`);
      }
    }
  }
}

@Global()
@Module({ providers: [DomainEvents], exports: [DomainEvents] })
export class DomainEventsModule {}
