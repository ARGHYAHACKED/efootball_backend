import { HOST_GROUPS, HOST_USERNAME_PREFIX, type HostGroup } from '@kickoff/shared';

/** Accounts per shift group (48 / 3). */
export const HOSTS_PER_GROUP = 16;
export const HOST_CODE_REGEX = /^HOST-\d{3}$/;
/** Host usernames keep the official prefix so players can always tell them apart. */
export const HOST_USERNAME_REGEX = new RegExp(`^${HOST_USERNAME_PREFIX}[A-Za-z0-9_]{1,${20 - HOST_USERNAME_PREFIX.length}}$`);

const pad = (n: number) => String(n).padStart(3, '0');
export const hostCode = (n: number) => `HOST-${pad(n)}`;
export const hostUsername = (n: number) => `${HOST_USERNAME_PREFIX}${pad(n)}`;
/** Reserved `.invalid` domain: never deliverable, so no mail can reach or reset a host account. */
export const hostEmail = (n: number) => `host-${pad(n)}@hosts.kickoffarena.invalid`;
/** HOST-001…016 → A, 017…032 → B, 033…048 → C. */
export const groupForNumber = (n: number): HostGroup => HOST_GROUPS[Math.min(2, Math.floor((n - 1) / HOSTS_PER_GROUP))];

/** Players may not register names that look like platform host accounts. */
export function isReservedHostUsername(name: string) {
  return name.toLowerCase().startsWith(HOST_USERNAME_PREFIX.replace(/_$/, '').toLowerCase());
}

export interface ShiftInput {
  anchorAt: Date;
  shiftHours: number;
  paused?: boolean;
  pausedGroup?: string | null;
  pausedAt?: Date | null;
}

export interface ShiftInfo {
  group: HostGroup;
  paused: boolean;
  /** When the group on duty started (UTC instant). */
  startedAt: Date | null;
  /** When the next group takes over; null while paused. */
  endsAt: Date | null;
  nextGroup: HostGroup | null;
  shiftHours: number;
}

/**
 * The group on duty at `now`. Pure arithmetic on UTC epoch milliseconds, so it is
 * timezone-safe and gives the same answer after any restart:
 * shift index = floor((now - anchorAt) / shiftHours), group = index mod 3.
 */
export function computeShift(s: ShiftInput, now: Date = new Date()): ShiftInfo {
  const len = s.shiftHours * 3_600_000;
  if (s.paused) {
    const group = (HOST_GROUPS as readonly string[]).includes(s.pausedGroup ?? '') ? (s.pausedGroup as HostGroup) : 'A';
    return { group, paused: true, startedAt: s.pausedAt ?? null, endsAt: null, nextGroup: null, shiftHours: s.shiftHours };
  }
  const index = Math.floor((now.getTime() - s.anchorAt.getTime()) / len);
  const gi = ((index % 3) + 3) % 3;
  const startedAt = new Date(s.anchorAt.getTime() + index * len);
  return {
    group: HOST_GROUPS[gi],
    paused: false,
    startedAt,
    endsAt: new Date(startedAt.getTime() + len),
    nextGroup: HOST_GROUPS[(gi + 1) % 3],
    shiftHours: s.shiftHours,
  };
}

/** When `group` is next on duty (now if it is on duty). Null while paused. */
export function nextShiftStart(s: ShiftInput, group: string, now: Date = new Date()): Date | null {
  const cur = computeShift(s, now);
  if (cur.paused || !cur.startedAt) return null;
  if (cur.group === group) return cur.startedAt;
  const len = s.shiftHours * 3_600_000;
  const steps = (HOST_GROUPS.indexOf(group as HostGroup) - HOST_GROUPS.indexOf(cur.group) + 3) % 3;
  return new Date(cur.startedAt.getTime() + steps * len);
}

/** Anchor that puts `group` on duty starting exactly at `now`. */
export function anchorFor(group: string, shiftHours: number, now: Date = new Date()) {
  return new Date(now.getTime() - HOST_GROUPS.indexOf(group as HostGroup) * shiftHours * 3_600_000);
}
