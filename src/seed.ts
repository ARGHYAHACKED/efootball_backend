/**
 * Development seed. Creates sample users for all four roles plus rooms, matches,
 * tournaments and community posts, using the real services so stats, ELO and
 * brackets are genuine.
 *
 *   pnpm --filter backend seed            (adds data if the DB is empty)
 *   pnpm --filter backend seed -- --reset (wipes the dev database first)
 *
 * Refuses to run when NODE_ENV=production.
 */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import type { Connection, Model } from 'mongoose';
import {
  ADMIN_PERMISSIONS, INDIAN_STATES, MatchCategory, MatchStatus, MatchType, PostCategory, RegistrationStatus, Role, RoomStatus,
  RoomVisibility, TournamentStatus,
} from '@kickoff/shared';
import { AppModule } from './app.module.js';
import { AuthService } from './modules/auth/auth.service.js';
import { MatchesService } from './modules/matches/matches.service.js';
import { TournamentEngine } from './modules/tournaments/tournament-engine.service.js';

if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to seed: NODE_ENV=production');
  process.exit(1);
}

const PASSWORD = process.env.SEED_PASSWORD ?? 'Password123';
const PLATFORMS = ['mobile', 'ps5', 'mobile', 'pc', 'mobile', 'ps4', 'xbox'];
const NAMES = [
  'Arjun Nair', 'Rohan Das', 'Priya Sharma', 'Aditya Rao', 'Kabir Singh', 'Sneha Iyer', 'Vikram Patil', 'Ananya Ghosh',
  'Rahul Menon', 'Ishaan Verma', 'Meera Pillai', 'Siddharth Jain', 'Farhan Qureshi', 'Neha Kulkarni', 'Aman Gill',
  'Tanvi Reddy', 'Karthik Raja', 'Zoya Khan', 'Dev Mehta', 'Riya Banerjee',
];
const STATES = ['Kerala', 'West Bengal', 'Maharashtra', 'Karnataka', 'Delhi', 'Tamil Nadu', 'Telangana', 'Punjab', 'Gujarat', 'Assam'];

async function main() {
  process.env.NODE_ENV = process.env.NODE_ENV ?? 'development';
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  const conn = app.get<Connection>(getConnectionToken());
  const model = <T = any>(name: string) => app.get<Model<T>>(getModelToken(name));
  const users = model('User');
  const profiles = model('PlayerProfile');

  if (process.argv.includes('--reset')) {
    await conn.dropDatabase();
    await Promise.all(Object.values(conn.models).map((m) => m.init()));
    console.log('Database reset.');
  } else if ((await users.countDocuments()) > 0) {
    console.log('Database already has users; run with --reset to reseed. Nothing done.');
    await app.close();
    return;
  }

  const hash = await AuthService.hashPassword(PASSWORD);
  const mkUser = async (username: string, role: Role, extra: Record<string, unknown> = {}, profile: Record<string, unknown> = {}) => {
    const u = await users.create({
      email: `${username.toLowerCase()}@kickoff.dev`, username, usernameLower: username.toLowerCase(), passwordHash: hash,
      role, emailVerified: true, lastLoginAt: new Date(), ...extra,
    });
    await profiles.create({
      user: u._id, username, fullName: profile.fullName ?? username, country: 'India', profileCompleted: true,
      state: 'Maharashtra', city: 'Mumbai', platform: 'mobile', efootballId: `${Array.from({ length: 4 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join('')}-${[0, 0, 0].map(() => String(Math.floor(Math.random() * 1000)).padStart(3, '0')).join('-')}`,
      bio: 'eFootball grinder.', experienceYears: 3, ...profile,
    });
    return u;
  };

  const superAdmin = await mkUser('superadmin', Role.SUPER_ADMIN, { permissions: ADMIN_PERMISSIONS }, { fullName: 'Platform Owner' });
  const admin = await mkUser('admin', Role.ADMIN, { permissions: ADMIN_PERMISSIONS }, { fullName: 'Ops Admin' });
  const organizer = await mkUser('organizer', Role.ORGANIZER, {}, { fullName: 'Kochi Esports League', state: 'Kerala', city: 'Kochi' });
  const players = [];
  for (let i = 0; i < NAMES.length; i++) {
    const [first] = NAMES[i].split(' ');
    players.push(await mkUser(i === 0 ? 'player' : `${first.toLowerCase()}_${10 + i}`, Role.PLAYER, {}, {
      fullName: NAMES[i], state: STATES[i % STATES.length], city: '', platform: PLATFORMS[i % PLATFORMS.length],
      bio: ['Possession football only.', 'Counter-attack specialist.', 'Quick passing, high press.', 'Long ball merchant.'][i % 4],
    }));
  }
  console.log(`Users: super admin, admin, organizer, ${players.length} players`);

  // ---- Ranked & casual history (real ELO via MatchesService.finalize) ----
  const matchesSvc = app.get(MatchesService);
  const matches = model('Match');
  const rand = (n: number) => Math.floor(Math.random() * n);
  for (let i = 0; i < 70; i++) {
    const a = players[rand(players.length)];
    let b = players[rand(players.length)];
    while (String(b._id) === String(a._id)) b = players[rand(players.length)];
    const ranked = i % 3 !== 0;
    const skewA = players.indexOf(a) < 6 ? 2 : 0; // a few stronger players
    const m = await matches.create({
      category: ranked ? MatchCategory.COMPETITIVE : MatchCategory.CASUAL, matchType: ranked ? MatchType.RANKED : MatchType.FRIENDLY,
      platform: 'mobile', sides: [{ users: [a._id] }, { users: [b._id] }], participants: [a._id, b._id], status: MatchStatus.AWAITING_RESULT,
    });
    await matchesSvc.finalize(m._id, { scoreA: rand(4) + skewA, scoreB: rand(4) });
    // Spread confirmations over the last 40 days for weekly/monthly boards.
    await matches.updateOne({ _id: m._id }, { $set: { confirmedAt: new Date(Date.now() - rand(40) * 86_400_000 - rand(86_400_000)) } });
  }
  console.log('Matches: 70 confirmed (ranked + casual)');

  // ---- Open rooms ----
  const rooms = model('Room');
  const roomParticipants = model('RoomParticipant');
  const roomDefs = [
    { title: 'Ranked 1v1 · Div 3+ only', matchType: 'ranked', platform: 'mobile', owner: players[1], requirements: 'Div 3 or above' },
    { title: 'Chill friendlies, no meta teams', matchType: 'friendly', platform: 'ps5', owner: players[2] },
    { title: '2v2 co-op — need a duo', matchType: '2v2', platform: 'mobile', owner: players[3] },
    { title: 'Late night ranked grind', matchType: 'ranked', platform: 'pc', owner: players[4] },
  ];
  for (const r of roomDefs) {
    const room = await rooms.create({
      ...r, owner: r.owner._id, visibility: RoomVisibility.PUBLIC, status: RoomStatus.OPEN, capacity: r.matchType === '2v2' ? 4 : 2,
      gameRoomId: `${100000 + rand(899999)}`, gameRoomPassword: `${1000 + rand(8999)}`, description: 'Join and send a friend request in-game.',
    });
    await roomParticipants.create({ room: room._id, user: r.owner._id, isOwner: true });
  }
  console.log(`Rooms: ${roomDefs.length} open public rooms`);

  // ---- Tournaments ----
  const tournaments = model('Tournament');
  const regs = model('TournamentRegistration');
  const day = 86_400_000;
  const now = Date.now();
  const base = {
    organizer: organizer._id, gameVersion: 'eFootball 2026', rules: '1. 10-minute matches, Normal speed.\n2. Screenshot the final score.\n3. Disconnect = replay from same score.\n4. Be on time: 10-minute grace.',
    eligibility: 'Indian residents with a completed profile.', approvedBy: admin._id, approvedAt: new Date(),
  };
  const open = await tournaments.create({
    ...base, name: 'Monsoon Mobile Cup', slug: 'monsoon-mobile-cup', platform: 'mobile', format: 'knockout', maxParticipants: 32,
    registrationStart: new Date(now - 2 * day), registrationDeadline: new Date(now + 5 * day), startDate: new Date(now + 6 * day),
    entryFee: 0, prizePool: 500000, prizeSplits: [{ placement: 1, amount: 300000 }, { placement: 2, amount: 200000 }],
    status: TournamentStatus.REGISTRATION_OPEN, featured: true, description: 'Free-entry knockout for mobile players across India.',
  });
  await tournaments.create({
    ...base, name: 'PS5 Premier League', slug: 'ps5-premier-league', platform: 'ps5', format: 'league', maxParticipants: 10,
    registrationStart: new Date(now + 3 * day), registrationDeadline: new Date(now + 10 * day), startDate: new Date(now + 12 * day),
    entryFee: 9900, prizePool: 1000000, prizeSplits: [{ placement: 1, amount: 600000 }, { placement: 2, amount: 400000 }],
    status: TournamentStatus.UPCOMING, description: 'Round-robin league. ₹99 entry.',
  });
  await tournaments.create({
    ...base, name: 'Duo Derby 2v2', slug: 'duo-derby-2v2', platform: 'mobile', format: 'duo_knockout', maxParticipants: 16,
    registrationStart: new Date(now - day), registrationDeadline: new Date(now + 7 * day), startDate: new Date(now + 8 * day),
    entryFee: 0, prizePool: 0, status: TournamentStatus.REGISTRATION_OPEN, description: 'Bring a partner. Free entry.',
  });
  await tournaments.create({
    ...base, name: 'Bengal Masters (draft)', slug: 'bengal-masters', platform: 'mobile', format: 'group_knockout', maxParticipants: 16,
    registrationStart: new Date(now + 2 * day), registrationDeadline: new Date(now + 9 * day), startDate: new Date(now + 10 * day),
    entryFee: 4900, prizePool: 300000, status: TournamentStatus.PENDING_APPROVAL, approvedBy: undefined, approvedAt: undefined,
    stateRestriction: 'West Bengal', description: 'Group stage + knockout for West Bengal players.',
  });
  // A few registrations on the open cup
  for (const p of players.slice(0, 9)) {
    await regs.create({ tournament: open._id, user: p._id, displayName: p.username, status: RegistrationStatus.CONFIRMED, confirmedAt: new Date() });
  }
  await tournaments.updateOne({ _id: open._id }, { $set: { registeredCount: 9 } });

  // A completed tournament, played through the real engine.
  const done = await tournaments.create({
    ...base, name: 'Winter Clash 2025', slug: 'winter-clash-2025', platform: 'mobile', format: 'knockout', maxParticipants: 8,
    registrationStart: new Date(now - 30 * day), registrationDeadline: new Date(now - 20 * day), startDate: new Date(now - 19 * day),
    entryFee: 0, prizePool: 200000, prizeSplits: [{ placement: 1, amount: 200000 }], status: TournamentStatus.REGISTRATION_CLOSED,
    description: 'Season opener.',
  });
  for (const p of players.slice(0, 7)) {
    await regs.create({ tournament: done._id, user: p._id, displayName: p.username, status: RegistrationStatus.CONFIRMED, confirmedAt: new Date(now - 25 * day) });
  }
  await tournaments.updateOne({ _id: done._id }, { $set: { registeredCount: 7 } });
  const engine = app.get(TournamentEngine);
  await engine.start(String(done._id), { sub: String(organizer._id), role: Role.ORGANIZER, permissions: [], username: 'organizer' });
  for (let guard = 0; guard < 10; guard++) {
    const open = await matches.find({ tournament: done._id, status: MatchStatus.AWAITING_RESULT });
    if (!open.length) break;
    for (const m of open) await matchesSvc.finalize(m._id, { scoreA: 2 + rand(2), scoreB: rand(2) });
  }
  console.log('Tournaments: 1 open (featured), 1 upcoming paid, 1 duo, 1 pending approval, 1 completed');

  // ---- Community ----
  const posts = model('Post');
  const postDefs: [number, string, string][] = [
    [1, PostCategory.LOOKING_FOR_MATCH, 'Looking for a ranked 1v1 tonight around 10 PM IST. Div 2, mobile. Drop your ID!'],
    [5, PostCategory.MATCH_RESULTS, 'Finally beat my rival 4-2 after three straight losses. Switched to 4-2-2-2 and it clicked.'],
    [8, PostCategory.RECRUITMENT, 'Building a Kerala squad for the Duo Derby. Need a defensive-minded partner.'],
    [3, PostCategory.GENERAL, 'What formation are you all running this season? Quick counter feels overpowered.'],
    [11, PostCategory.MATCH_CHALLENGE, 'Open challenge: anyone above 1050 ELO, best of three, PS5. Room in my profile.'],
  ];
  for (const [i, category, content] of postDefs) {
    await posts.create({ author: players[i]._id, category, content, createdAt: new Date(now - rand(5) * day) });
  }
  await posts.create({ author: organizer._id, category: PostCategory.TOURNAMENT_ANNOUNCEMENT, content: 'Monsoon Mobile Cup registrations are open — free entry, ₹5,000 prize pool!', tournament: open._id });
  console.log('Community: 6 posts');

  console.log('\nDevelopment accounts (password for all: ' + PASSWORD + '):');
  console.table([
    { role: 'super_admin', login: 'superadmin' },
    { role: 'admin', login: 'admin' },
    { role: 'organizer', login: 'organizer' },
    { role: 'player', login: 'player' },
  ]);
  void superAdmin;
  await app.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
