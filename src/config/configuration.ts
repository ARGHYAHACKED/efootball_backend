/**
 * Centralised, typed configuration. Every value comes from the environment;
 * nothing secret is hard-coded. In production the required secrets must be
 * present or the app refuses to boot.
 */
export interface AppConfig {
  nodeEnv: string;
  isProduction: boolean;
  port: number;
  frontendUrl: string;
  backendUrl: string;
  mongodbUri?: string;
  jwt: { secret: string; refreshSecret: string; accessTtl: string; refreshTtlDays: number };
  razorpay: { keyId?: string; keySecret?: string; webhookSecret?: string; enabled: boolean };
  google: { clientId?: string; clientSecret?: string; enabled: boolean };
  cloudinary: { cloudName?: string; apiKey?: string; apiSecret?: string; enabled: boolean };
  email: { host?: string; port: number; user?: string; password?: string; from: string; enabled: boolean };
  redisUrl?: string;
}

const DEV_ONLY_SECRET = 'dev-only-insecure-secret-change-me';

export default function configuration(): { app: AppConfig } {
  const env = process.env;
  const nodeEnv = env.NODE_ENV ?? 'development';
  const isProduction = nodeEnv === 'production';

  if (isProduction) {
    const required = ['MONGODB_URI', 'JWT_SECRET', 'JWT_REFRESH_SECRET', 'FRONTEND_URL'];
    const missing = required.filter((k) => !env[k]);
    if (missing.length) {
      throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
    }
  }

  const razorpayEnabled = Boolean(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET);
  return {
    app: {
      nodeEnv,
      isProduction,
      port: Number(env.PORT ?? 4000),
      // FRONTEND_URL may list several origins (main site, super admin console); links in emails use the first.
      frontendUrl: (env.FRONTEND_URL ?? 'http://localhost:3000').split(',')[0].trim().replace(/\/$/, ''),
      backendUrl: (env.BACKEND_URL ?? 'http://localhost:4000').trim().replace(/\/$/, ''),
      mongodbUri: env.MONGODB_URI || undefined,
      jwt: {
        secret: env.JWT_SECRET ?? DEV_ONLY_SECRET,
        refreshSecret: env.JWT_REFRESH_SECRET ?? `${DEV_ONLY_SECRET}-refresh`,
        accessTtl: env.JWT_ACCESS_TTL ?? '15m',
        refreshTtlDays: Number(env.JWT_REFRESH_TTL_DAYS ?? 30),
      },
      razorpay: {
        keyId: env.RAZORPAY_KEY_ID,
        keySecret: env.RAZORPAY_KEY_SECRET,
        webhookSecret: env.RAZORPAY_WEBHOOK_SECRET,
        enabled: razorpayEnabled,
      },
      google: {
        clientId: env.GOOGLE_CLIENT_ID,
        clientSecret: env.GOOGLE_CLIENT_SECRET,
        enabled: Boolean(env.GOOGLE_CLIENT_ID),
      },
      cloudinary: {
        cloudName: env.CLOUDINARY_CLOUD_NAME,
        apiKey: env.CLOUDINARY_API_KEY,
        apiSecret: env.CLOUDINARY_API_SECRET,
        enabled: Boolean(env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_API_KEY && env.CLOUDINARY_API_SECRET),
      },
      email: {
        host: env.EMAIL_HOST,
        port: Number(env.EMAIL_PORT ?? 587),
        user: env.EMAIL_USER,
        password: env.EMAIL_PASSWORD,
        from: env.EMAIL_FROM ?? 'KickOff Arena <no-reply@kickoffarena.local>',
        enabled: Boolean(env.EMAIL_HOST && env.EMAIL_USER && env.EMAIL_PASSWORD),
      },
      redisUrl: env.REDIS_URL || undefined,
    },
  };
}
