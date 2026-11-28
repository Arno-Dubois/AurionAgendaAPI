import { readFileSync } from "node:fs";
import { z } from "zod";

export class ConfigError extends Error {
  override name = "ConfigError";
}

export const positiveInt = (fallback: number) =>
  z.coerce.number().int().positive().default(fallback);

/** Validates `env` against `schema`, treating empty strings as unset so defaults apply. */
export function parseEnv<T extends z.ZodType>(schema: T, env: NodeJS.ProcessEnv): z.output<T> {
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ""));
  const parsed = schema.safeParse(cleaned);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `  - ${issue.path.join(".")}: ${issue.message}`)
      .join("\n");
    throw new ConfigError(`Invalid configuration:\n${issues}`);
  }
  return parsed.data;
}

/**
 * Lets each variable in `names` be read from the file named by `<NAME>_FILE` instead, the
 * convention for Docker and Compose secrets (mounted under `/run/secrets`). A secret read from
 * a file stays out of the process environment and out of `docker inspect`.
 *
 * One trailing newline is removed, since editors and `echo` add one.
 */
export function readSecretFiles(
  env: NodeJS.ProcessEnv,
  names: readonly string[],
  readFile: (path: string) => string = (path) => readFileSync(path, "utf8"),
): NodeJS.ProcessEnv {
  const resolved = { ...env };
  for (const name of names) {
    const path = env[`${name}_FILE`];
    if (path === undefined || path === "") continue;
    if (env[name] !== undefined && env[name] !== "") {
      throw new ConfigError(`Invalid configuration:\n  - set ${name} or ${name}_FILE, not both`);
    }
    let value: string;
    try {
      value = readFile(path);
    } catch (error) {
      const reason = error instanceof Error && "code" in error ? String(error.code) : "unreadable";
      throw new ConfigError(
        `Invalid configuration:\n  - ${name}_FILE: cannot read ${path} (${reason})`,
      );
    }
    resolved[name] = value.replace(/\r?\n$/, "");
  }
  return resolved;
}
