import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { getModelToken } from '@nestjs/mongoose';
import request from 'supertest';
import type { Model } from 'mongoose';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/main.js';
import { User } from '../src/modules/users/schemas/user.schema.js';
import { PlayerProfile } from '../src/modules/profiles/schemas/player-profile.schema.js';

export interface TestUser {
  id: string;
  username: string;
  token: string;
}

export async function createTestApp() {
  process.env.NODE_ENV = 'test';
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ rawBody: true });
  configureApp(app);
  await app.init();
  const http = app.getHttpServer();
  let counter = 0;

  const api = () => request(http);

  async function register(overrides: Partial<{ username: string; role: string; permissions: string[]; profile: Record<string, unknown> }> = {}): Promise<TestUser> {
    counter += 1;
    const username = overrides.username ?? `player_${Date.now() % 100000}_${counter}`;
    const res = await api()
      .post('/api/v1/auth/register')
      .send({ email: `${username}@test.local`, username, password: 'password123', fullName: `Test ${username}` })
      .expect(201);
    const id = res.body.user.id as string;
    if (overrides.role || overrides.permissions) {
      const users = app.get<Model<any>>(getModelToken(User.name));
      await users.updateOne({ _id: id }, { $set: { role: overrides.role ?? 'player', permissions: overrides.permissions ?? [] } });
    }
    if (overrides.profile) {
      const profiles = app.get<Model<any>>(getModelToken(PlayerProfile.name));
      await profiles.updateOne({ user: id }, { $set: overrides.profile });
    }
    // Re-login so the token carries any role change.
    const login = await api().post('/api/v1/auth/login').send({ identifier: username, password: 'password123' }).expect(200);
    return { id, username, token: login.body.accessToken };
  }

  const as = (u: TestUser) => ({
    get: (url: string) => api().get(`/api/v1${url}`).set('Authorization', `Bearer ${u.token}`),
    post: (url: string, body?: object) => api().post(`/api/v1${url}`).set('Authorization', `Bearer ${u.token}`).send(body ?? {}),
    patch: (url: string, body?: object) => api().patch(`/api/v1${url}`).set('Authorization', `Bearer ${u.token}`).send(body ?? {}),
    delete: (url: string) => api().delete(`/api/v1${url}`).set('Authorization', `Bearer ${u.token}`),
  });

  return { app, api, register, as, model: <T = any>(name: string) => app.get<Model<T>>(getModelToken(name)) };
}
