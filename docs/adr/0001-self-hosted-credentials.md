# ADR 0001: Self-hosted, one instance per student

- **Status:** accepted (milestone 1), revisited for packaging in milestone 4
- **Date:** 2026-11-13

## Context

Aurion has no API and no delegated access (OAuth, app passwords): the only way to read a
timetable is to log in with the student's own username and password, exactly like the
browser does. Calendar subscriptions make this worse: Google, Apple and Outlook refresh an
iCal feed unattended, every few hours, so the server must be able to log in **without the
student present**. Whoever runs the server therefore holds a reusable password, which
single sign-on often shares with other school services.

The options considered:

1. **A shared service** where students submit their credentials. Convenient, but the
   operator stores many students' main passwords. Encrypting them at rest does not help
   much: the server needs the key to log in, so a compromise of the running server exposes
   every account.
2. **Session cookies instead of passwords.** Aurion sessions expire after inactivity (see
   the "session expired" capture in [the protocol notes](../aurion-protocol.md)), so a feed
   would stop working within hours.
3. **Self-hosted, one instance per student**, configured with their own credentials.

## Decision

Option 3. Each student runs their own instance; credentials come from the environment
(`.env`) or from files (`<NAME>_FILE`, for Docker secrets), are never written anywhere by
the application, and are only sent to Aurion.

Consequences for the code:

- `Credentials` hides the password from `JSON.stringify`, `console.log` and string
  conversion; reading it requires an explicit `revealPassword()`.
- The configuration accepts `AURION_PASSWORD_FILE`, so the password can stay out of the
  container's environment (`docker inspect`, `/proc/<pid>/environ`).
- The API listens on `127.0.0.1` by default and warns when exposed without `API_TOKEN`.
- The feed token is a separate secret from `API_TOKEN`, compared in constant time and
  redacted from logs, since a calendar URL ends up in places a password would not
  (calendar settings, shared screenshots).
- The Docker image contains no credentials and the build context is an allow-list, so a
  `.env` or a HAR capture can never be baked into an image by mistake.

## Consequences

- Each student needs a machine that stays on and a public HTTPS URL for the feed. The
  [self-hosting guide](../self-hosting.md) keeps this to a `docker compose` command, with
  Caddy or Tailscale Funnel for HTTPS.
- No database, no key management, no account system: the service is stateless, and
  restarting it loses nothing but the cache.
