import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { HOST_SHIFT_HOURS } from '@kickoff/shared';
import { HostShiftState, type HostShiftStateDocument } from './schemas/host.schemas.js';
import { anchorFor, computeShift, nextShiftStart, type ShiftInfo } from './host-utils.js';

const KEY = 'global';

/**
 * Persisted 8-hour rotation of the three host groups. Nothing is kept in memory:
 * every call reads the single `hostShiftState` document, so a Render restart (or a
 * second instance) always computes the same group on duty.
 */
@Injectable()
export class HostShiftService {
  constructor(@InjectModel(HostShiftState.name) private readonly states: Model<HostShiftStateDocument>) {}

  /** Read the rotation record, creating it on first use with group A starting now. */
  async state(now = new Date()) {
    const existing = await this.states.findOne({ key: KEY }).lean();
    if (existing) return existing;
    try {
      await this.states.updateOne(
        { key: KEY },
        { $setOnInsert: { key: KEY, anchorAt: now, shiftHours: HOST_SHIFT_HOURS, paused: false, currentGroup: 'A', currentShiftStartedAt: now } },
        { upsert: true },
      );
    } catch (err: any) {
      if (err?.code !== 11000) throw err; // another instance created it first
    }
    return (await this.states.findOne({ key: KEY }).lean())!;
  }

  async current(now = new Date()): Promise<ShiftInfo & { lastTickAt?: Date; lastRotationAt?: Date; pausedAt?: Date }> {
    const s = await this.state(now);
    return { ...computeShift(s, now), lastTickAt: s.lastTickAt, lastRotationAt: s.lastRotationAt, pausedAt: s.pausedAt };
  }

  async nextStartFor(group: string, now = new Date()) {
    return nextShiftStart(await this.state(now), group, now);
  }

  /**
   * Record the group the scheduler sees on duty. Returns the new shift when this call is
   * the one that noticed a change (an atomic compare-and-set, so two servers never both
   * report the same rotation), otherwise null.
   */
  async recordTick(now = new Date()): Promise<ShiftInfo | null> {
    const s = await this.state(now);
    const shift = computeShift(s, now);
    const startedAt = shift.startedAt ?? s.currentShiftStartedAt ?? now;
    const changed = await this.states.findOneAndUpdate(
      { key: KEY, $or: [{ currentGroup: { $ne: shift.group } }, { currentShiftStartedAt: { $ne: startedAt } }] },
      { $set: { currentGroup: shift.group, currentShiftStartedAt: startedAt, lastRotationAt: now, lastTickAt: now } },
    );
    if (!changed) await this.states.updateOne({ key: KEY }, { $set: { lastTickAt: now } });
    return changed ? shift : null;
  }

  /** Freeze the rotation: the group on duty stays and no rooms are opened automatically. */
  async pause(actorId: string, now = new Date()) {
    const s = await this.state(now);
    if (s.paused) throw new ConflictException('The shift rotation is already paused');
    const shift = computeShift(s, now);
    await this.states.updateOne({ key: KEY }, { $set: { paused: true, pausedGroup: shift.group, pausedAt: now, pausedBy: actorId } });
    return this.current(now);
  }

  /** Resume: the group that was on duty when paused gets a fresh 8-hour shift from now. */
  async resume(now = new Date()) {
    const s = await this.state(now);
    if (!s.paused) throw new ConflictException('The shift rotation is not paused');
    const group = s.pausedGroup ?? 'A';
    await this.states.updateOne(
      { key: KEY },
      { $set: { paused: false, anchorAt: anchorFor(group, s.shiftHours, now) }, $unset: { pausedGroup: 1, pausedAt: 1, pausedBy: 1 } },
    );
    return this.current(now);
  }

  /** Put `group` on duty right now with a full shift; the rotation continues from there. */
  async startGroup(group: string, now = new Date()) {
    const s = await this.state(now);
    if (s.paused) throw new BadRequestException('Resume the rotation before starting a group');
    await this.states.updateOne({ key: KEY }, { $set: { anchorAt: anchorFor(group, s.shiftHours, now) } });
    return this.current(now);
  }
}
