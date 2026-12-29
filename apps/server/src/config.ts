import { api } from '@openjim/contracts';
import { z } from 'zod';

const Settings = z.object({
  /** Unset means development, unless the server has a public address: then it has to be said. */
  NODE_ENV: z.enum(['development', 'test', 'production']).optional(),
  DATABASE_URL: z.string().min(1),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().default(4000),
  /** api: HTTP only. worker: jobs only. all: both in one process (small installs). */
  ROLE: z.enum(['api', 'worker', 'all']).default('all'),
  /** Comma-separated origins allowed to send cookie-authenticated writes. */
  WEB_ORIGINS: z.string().default('http://localhost:3000'),
  SESSION_TTL_DAYS: z.coerce.number().int().positive().default(30),
  /**
   * Who may set up a gym here. first-gym: whoever comes first, and nobody once there is a gym. open: anyone, for
   * servers that host gyms of others. Defaults to first-gym in production and open in development.
   */
  REGISTRATION: z.enum(['first-gym', 'open']).optional(),
  /** Sign-in and registration attempts allowed per client address per minute. */
  AUTH_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(10),
  /**
   * Which proxies in front of this API to believe about a caller's address: how many there are,
   * or their addresses (comma-separated). Unset = none, because anyone can send the header.
   */
  TRUST_PROXY: z.string().optional(),
  LOG_LEVEL: z.string().default('info'),
  /** 32 random bytes, base64. Encrypts payment provider keys at rest. Required to connect Stripe. */
  SECRETS_KEY: z.string().optional(),
  /** Where this API is reachable from the internet; used to show each gym its webhook address. */
  PUBLIC_API_URL: z.string().url().optional(),
  /** Comma-separated URL schemes of mobile apps that a hosted payment form may return to. */
  APP_RETURN_SCHEMES: z.string().default('openjim'),
  /** Where people open the web app; links in messages point here. Defaults to the first of WEB_ORIGINS. */
  PUBLIC_WEB_URL: z.string().url().optional(),
  /** Where the source code of this installation is. If you changed OpenJim, its license has you offer your version to everyone who uses it. */
  SOURCE_URL: z.url({ protocol: /^https?$/ }).default('https://github.com/bloxsome/openjim'),
  /**
   * The installation's own sender: password resets always use it, and gyms
   * without their own account send through it. Development uses in-memory fakes.
   */
  SYSTEM_EMAIL_PROVIDER: z.string().optional(),
  SYSTEM_EMAIL_FROM: z.string().optional(),
  /** A domain whose email the shared email account takes in. Answers to what staff write then arrive in the inbox. */
  SYSTEM_EMAIL_REPLY_DOMAIN: api.MessagingSettings.shape.emailReplyDomain.unwrap().optional(),
  SYSTEM_SMS_PROVIDER: z.string().optional(),
  /** Sends notifications to the app; without it there are none. It belongs to whoever publishes the app, so gyms have no say in it. */
  SYSTEM_PUSH_PROVIDER: z.string().optional(),
  /** Only for an Expo account with "enhanced security for push notifications". */
  EXPO_ACCESS_TOKEN: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),
  RESEND_WEBHOOK_SECRET: z.string().optional(),
  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  /** A phone number (+15551234567) or messaging service (MG…). */
  TWILIO_SENDER: z.string().optional(),
  /**
   * Whether gyms may send marketing through the installation's sender. Off by
   * default in production: one gym's spam complaints would hurt every gym's mail.
   */
  SYSTEM_SENDER_ALLOWS_MARKETING: z.enum(['true', 'false']).optional(),
  /**
   * How many emails, and how many texts, each gym may send through the installation's sender in 24 hours. 0: none, a gym
   * needs its own account. Messages about accounts do not count. Defaults to 200 in production when anyone can set up a gym.
   */
  SYSTEM_SENDER_DAILY_LIMIT: z.coerce.number().int().nonnegative().optional(),
});
type Setting = keyof z.infer<typeof Settings>;

/** What a provider needs to work as the installation's own sender. */
const SENDER_NEEDS: Record<string, Setting[]> = {
  resend: ['SYSTEM_EMAIL_FROM', 'RESEND_API_KEY', 'RESEND_WEBHOOK_SECRET'],
  twilio: ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_SENDER'],
};

/** Whether an address leads to this computer only. */
export const isLocal = (url: string) => URL.canParse(url) && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);

const listOf = (value: string) => value.split(',').map((o) => o.trim()).filter(Boolean);

/** Settings that are fine one by one can still make no sense together. */
const Env = Settings.superRefine((e, ctx) => {
  const refuse = (setting: Setting, message: string) => ctx.addIssue({ code: 'custom', path: [setting], message });
  for (const chosen of ['SYSTEM_EMAIL_PROVIDER', 'SYSTEM_SMS_PROVIDER'] as const) {
    for (const needed of SENDER_NEEDS[e[chosen] ?? ''] ?? []) {
      if (!e[needed]) refuse(needed, `Required because ${chosen} is "${e[chosen]}"`);
    }
  }
  if (e.NODE_ENV === 'production' && e.SYSTEM_EMAIL_REPLY_DOMAIN && !e.SYSTEM_EMAIL_PROVIDER) {
    refuse('SYSTEM_EMAIL_PROVIDER', 'Required because SYSTEM_EMAIL_REPLY_DOMAIN is set: it is the account that takes the answers in');
  }
  if (e.NODE_ENV) return;
  // Development accepts pretended payments, which must not happen unnoticed where others can reach the server.
  const elsewhere = [...listOf(e.WEB_ORIGINS), e.PUBLIC_WEB_URL, e.PUBLIC_API_URL].find((url) => url && !isLocal(url));
  if (elsewhere) refuse('NODE_ENV', `Required because ${elsewhere} is not on this computer. Set it to "production", or to "development" to try things out`);
});

export type Config = ReturnType<typeof loadConfig>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  // Docker compose passes unset variables as empty strings.
  const parsed = Env.safeParse(Object.fromEntries(Object.entries(env).filter(([, v]) => v !== '')));
  if (!parsed.success) {
    throw new Error(`Invalid configuration:\n${z.prettifyError(parsed.error)}`);
  }
  const e = parsed.data;
  const webOrigins = listOf(e.WEB_ORIGINS);
  const production = e.NODE_ENV === 'production';
  const openRegistration = e.REGISTRATION ? e.REGISTRATION === 'open' : !production;
  return {
    env: e.NODE_ENV ?? 'development',
    databaseUrl: e.DATABASE_URL,
    host: e.HOST,
    port: e.PORT,
    role: e.ROLE,
    webOrigins,
    sessionTtlDays: e.SESSION_TTL_DAYS,
    openRegistration,
    authRateLimitPerMinute: e.AUTH_RATE_LIMIT_PER_MINUTE,
    trustProxy: e.TRUST_PROXY === undefined ? false : /^\d+$/.test(e.TRUST_PROXY) ? Number(e.TRUST_PROXY) : e.TRUST_PROXY,
    logLevel: e.LOG_LEVEL,
    secretsKey: e.SECRETS_KEY,
    publicApiUrl: (e.PUBLIC_API_URL ?? `http://localhost:${e.PORT}`).replace(/\/+$/, ''),
    publicWebUrl: (e.PUBLIC_WEB_URL ?? webOrigins[0] ?? 'http://localhost:3000').replace(/\/+$/, ''),
    sourceUrl: e.SOURCE_URL,
    systemSender: {
      emailProvider: e.SYSTEM_EMAIL_PROVIDER ?? (production ? undefined : 'fake-email'),
      emailFrom: e.SYSTEM_EMAIL_FROM ?? (production ? undefined : 'openjim@localhost.test'),
      emailReplyDomain: e.SYSTEM_EMAIL_REPLY_DOMAIN ?? (production ? undefined : 'replies.localhost.test'),
      smsProvider: e.SYSTEM_SMS_PROVIDER ?? (production ? undefined : 'fake-sms'),
      pushProvider: e.SYSTEM_PUSH_PROVIDER ?? (production ? undefined : 'fake-push'),
      expoAccessToken: e.EXPO_ACCESS_TOKEN,
      resend: { apiKey: e.RESEND_API_KEY, webhookSecret: e.RESEND_WEBHOOK_SECRET } as Record<string, string | undefined>,
      twilio: { accountSid: e.TWILIO_ACCOUNT_SID, authToken: e.TWILIO_AUTH_TOKEN, sender: e.TWILIO_SENDER } as Record<string, string | undefined>,
      allowsMarketing: e.SYSTEM_SENDER_ALLOWS_MARKETING ? e.SYSTEM_SENDER_ALLOWS_MARKETING === 'true' : !production,
      dailyLimit: e.SYSTEM_SENDER_DAILY_LIMIT ?? (production && openRegistration ? 200 : null),
    },
    appReturnSchemes: e.APP_RETURN_SCHEMES.split(',').map((o) => o.trim().toLowerCase()).filter(Boolean),
  };
}
