# KickOff Arena: Backend API

NestJS 12 + MongoDB (Mongoose 9) + Socket.IO API for the KickOff Arena eFootball community and tournament platform.

> Shared enums and types live in [`shared/`](shared/) and are installed as `@kickoff/shared`. The same folder exists in all three repos (backend, frontend, superadmin): when you change it, copy the change to the other two.

## Features

- JWT auth with rotating refresh cookies, lockout, Google sign-in, email verification and password reset
- Four roles (player, organizer, admin, super admin) with fine-grained admin permissions, enforced on every request
- Match rooms, results with opponent confirmation, disputes with evidence, and ELO ratings (casual games kept separate)
- Tournaments: knockout, league, group stage + knockout, 2v2; registrations, brackets, standings
- Razorpay entry fees: server-side signature verification, idempotent webhooks, refunds, prize payouts
- Community posts, friends, notifications (Socket.IO + email), moderation, audit logs, analytics
- Maintenance mode, platform settings, system health

## Run locally

Requires Node 22+.

```bash
npm install
cp .env.example .env     # leave MONGODB_URI empty to use a local in-memory MongoDB (dev only)
npm run build
npm run seed             # optional demo data: player / organizer / admin / superadmin accounts
npm start                # http://localhost:4000/api/v1, Swagger at /api/docs in development
```

Tests: `npm test` (unit) and `npm run test:e2e` (end-to-end, uses an in-memory MongoDB).

## Deploy on Render

1. **New > Web Service**, connect this repo. Or use **New > Blueprint** to pick up [`render.yaml`](render.yaml).
2. Settings, if you're not using the blueprint:

| Setting | Value |
|---|---|
| Runtime | Node |
| Build command | `npm ci --include=dev && npm run build` |
| Start command | `npm start` |
| Health check path | `/api/v1/health` |

3. Environment variables (production will not start without the first four):

| Variable | Notes |
|---|---|
| `NODE_ENV` | `production` |
| `MONGODB_URI` | MongoDB Atlas connection string. In Atlas Network Access, allow Render's outbound IPs (or `0.0.0.0/0`). |
| `JWT_SECRET`, `JWT_REFRESH_SECRET` | Two different long random strings |
| `FRONTEND_URL` | Your frontend's URL, e.g. `https://your-frontend.vercel.app`. Comma-separate several. Used for CORS, Socket.IO and email links. |
| `BACKEND_URL` | This service's public URL, e.g. `https://efootball-backend.onrender.com` |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Optional; paid entry stays off without them. Webhook URL: `<BACKEND_URL>/api/v1/payments/webhook` |
| `GOOGLE_CLIENT_ID` | Optional; Google sign-in is hidden without it |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | **Strongly recommended.** Render's disk is wiped on every deploy, so local uploads would disappear. |
| `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_USER`, `EMAIL_PASSWORD`, `EMAIL_FROM` | Optional SMTP for verification and reset emails |
| `SWAGGER_ENABLED` | `true` to expose `/api/docs` in production |

Render sets `PORT` itself. Never commit a real `.env`; it is git-ignored.

## First super admin (production)

The demo seed refuses to run in production, and sign-up can never create staff accounts. Create the owner account with the script:

1. In this repo's `.env` on your own computer, set:
   ```
   MONGODB_URI=<your production Atlas connection string>
   SUPER_ADMIN_EMAIL=you@example.com
   SUPER_ADMIN_USERNAME=kickoff_owner
   SUPER_ADMIN_PASSWORD=<12+ characters, letters and numbers>
   ```
2. Run `npm install && npm run build && npm run create-super-admin`.
3. Delete `SUPER_ADMIN_PASSWORD` (and the production `MONGODB_URI`, if you only added it for this) from `.env`.
4. Sign in at the Super Admin console.

The script only creates an account while no super admin exists, and refuses to take over an existing email or username. To change the password later, set the same email and username with a new password and run `npm run create-super-admin -- --reset-password` (this signs out all sessions). Every run is written to the audit log. Add further admins from the Super Admin dashboard.
