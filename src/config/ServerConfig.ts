import { z } from "zod";
import { parseEnv, positiveInt, readSecretFiles } from "./env.js";

export interface ServerConfig {
  host: string;
  port: number;
  /** When set, every /v1 request needs `Authorization: Bearer <token>`. */
  apiToken: string | null;
  /**
   * Secret in the iCal feed URL (`/cal/<token>.ics`). Calendar apps cannot send headers, so
   * the URL itself is the credential. Null disables the feed.
   */
  calendarToken: string | null;
  /** Name calendar apps show for the subscription. */
  calendarName: string;
  /** How long Aurion responses are reused. 0 disables the cache. */
  cacheTtlSeconds: number;
  logLevel: "fatal" | "error" | "warn" | "info" | "debug" | "trace" | "silent";
  /**
   * Which `X-Forwarded-For` hops to believe, so logs show the client's address rather than
   * the reverse proxy's. Passed to Fastify's `trustProxy`: false, true, or a comma-separated
   * list of proxy addresses / CIDRs (`loopback`, `uniquelocal` and so on are accepted).
   */
  trustProxy: boolean | string;
}

export const SERVER_DEFAULTS = {
  host: "127.0.0.1",
  port: 3000,
  calendarName: "Aurion timetable",
  cacheTtlSeconds: 900,
  logLevel: "info",
  trustProxy: false,
} as const;

/** Variables that may also be given as a file path in `<NAME>_FILE` (Docker secrets). */
export const SERVER_SECRETS = ["API_TOKEN", "CALENDAR_TOKEN"] as const;

const secret = () =>
  z.string().min(16, "must be at least 16 characters (try: openssl rand -hex 32)");

const EnvSchema = z.object({
  HOST: z.string().default(SERVER_DEFAULTS.host),
  PORT: positiveInt(SERVER_DEFAULTS.port).pipe(z.number().max(65_535)),
  API_TOKEN: secret().optional(),
  CALENDAR_TOKEN: secret()
    .regex(/^[\w-]+$/, "may only contain letters, digits, - and _ (it goes in a URL)")
    .optional(),
  CALENDAR_NAME: z.string().max(100).default(SERVER_DEFAULTS.calendarName),
  CACHE_TTL_SECONDS: z.coerce.number().int().nonnegative().default(SERVER_DEFAULTS.cacheTtlSeconds),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
    .default(SERVER_DEFAULTS.logLevel),
  TRUST_PROXY: z
    .string()
    .trim()
    .regex(
      /^[\w.:/]+(\s*,\s*[\w.:/]+)*$/,
      "must be true, false or a comma-separated list of proxy addresses",
    )
    .transform((value) => (value === "true" || value === "false" ? value === "true" : value))
    .default(SERVER_DEFAULTS.trustProxy),
});

/** Reads and validates the HTTP server settings from environment variables. */
export function loadServerConfigFromEnv(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const e = parseEnv(EnvSchema, readSecretFiles(env, SERVER_SECRETS));
  return {
    host: e.HOST,
    port: e.PORT,
    apiToken: e.API_TOKEN ?? null,
    calendarToken: e.CALENDAR_TOKEN ?? null,
    calendarName: e.CALENDAR_NAME,
    cacheTtlSeconds: e.CACHE_TTL_SECONDS,
    logLevel: e.LOG_LEVEL,
    trustProxy: e.TRUST_PROXY,
  };
}
