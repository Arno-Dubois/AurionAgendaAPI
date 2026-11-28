import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ConfigError, loadConfigFromEnv } from "../../../src/config/AurionConfig.js";
import { readSecretFiles } from "../../../src/config/env.js";
import { loadServerConfigFromEnv } from "../../../src/config/ServerConfig.js";

const dir = mkdtempSync(join(tmpdir(), "aurion-secrets-"));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function secretFile(name: string, content: string): string {
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
}

describe("readSecretFiles", () => {
  it("reads NAME from the file in NAME_FILE, dropping the trailing newline", () => {
    const env = readSecretFiles({ PASSWORD_FILE: secretFile("password", "s3cret\n") }, [
      "PASSWORD",
    ]);
    expect(env.PASSWORD).toBe("s3cret");
  });

  it("keeps the rest of the value as it is, spaces and inner newlines included", () => {
    const env = readSecretFiles({ PASSWORD_FILE: secretFile("spaces", " a b \r\n") }, ["PASSWORD"]);
    expect(env.PASSWORD).toBe(" a b ");
  });

  it("leaves variables without a _FILE alone, and ignores names it was not given", () => {
    const env = { PASSWORD: "plain", OTHER_FILE: "/does/not/exist" };
    expect(readSecretFiles(env, ["PASSWORD"])).toEqual(env);
  });

  it("treats an empty NAME_FILE as unset", () => {
    expect(readSecretFiles({ PASSWORD: "plain", PASSWORD_FILE: "" }, ["PASSWORD"]).PASSWORD).toBe(
      "plain",
    );
  });

  it("refuses NAME and NAME_FILE together, rather than guessing which one wins", () => {
    const env = { PASSWORD: "plain", PASSWORD_FILE: secretFile("both", "file") };
    expect(() => readSecretFiles(env, ["PASSWORD"])).toThrow(ConfigError);
    expect(() => readSecretFiles(env, ["PASSWORD"])).toThrow(/set PASSWORD or PASSWORD_FILE/);
  });

  it("names the variable and the path when the file cannot be read", () => {
    const missing = join(dir, "missing");
    expect(() => readSecretFiles({ PASSWORD_FILE: missing }, ["PASSWORD"])).toThrow(
      `PASSWORD_FILE: cannot read ${missing} (ENOENT)`,
    );
  });

  it("does not modify the environment it is given", () => {
    const env = { PASSWORD_FILE: secretFile("immutable", "x") };
    readSecretFiles(env, ["PASSWORD"]);
    expect(env).toEqual({ PASSWORD_FILE: env.PASSWORD_FILE });
  });
});

describe("Docker secrets in the configuration", () => {
  it("reads the Aurion login from AURION_USERNAME_FILE / AURION_PASSWORD_FILE", () => {
    const config = loadConfigFromEnv({
      AURION_USERNAME_FILE: secretFile("username", "jane.doe\n"),
      AURION_PASSWORD_FILE: secretFile("aurion-password", "s3cret\n"),
    });
    expect(config.credentials.username).toBe("jane.doe");
    expect(config.credentials.revealPassword()).toBe("s3cret");
  });

  it("reads API_TOKEN_FILE and CALENDAR_TOKEN_FILE, validating them like the variables", () => {
    const config = loadServerConfigFromEnv({
      API_TOKEN_FILE: secretFile("api", "api-token-0123456789\n"),
      CALENDAR_TOKEN_FILE: secretFile("calendar", "calendar-token-0123456789\n"),
    });
    expect(config).toMatchObject({
      apiToken: "api-token-0123456789",
      calendarToken: "calendar-token-0123456789",
    });
    expect(() =>
      loadServerConfigFromEnv({ CALENDAR_TOKEN_FILE: secretFile("short", "short\n") }),
    ).toThrow(/CALENDAR_TOKEN: must be at least 16 characters/);
  });
});
