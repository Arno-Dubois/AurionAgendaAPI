# Self-hosting guide

This guide gets your own instance running with Docker, then makes the iCal feed reachable
over HTTPS so Google Calendar, Apple Calendar or Outlook can subscribe to it.

```mermaid
flowchart LR
    G["Calendar app<br/>(Google, Apple, Outlook)"] -- "HTTPS<br/>/cal/TOKEN.ics" --> C
    subgraph host["Your server · docker compose"]
        C["Caddy<br/>TLS, only /cal/* public"] --> A["api<br/>read-only, non-root"]
        Y["You<br/>curl, scripts"] -- "127.0.0.1:3000<br/>/v1, /docs" --> A
    end
    A -- "your login" --> U["aurion.junia.com"]
```

What you need:

- A machine that stays on: a VPS, a home server or a Raspberry Pi (the image is published for
  `linux/amd64` and `linux/arm64`). The API uses about 70 MB of memory.
- [Docker Engine](https://docs.docker.com/engine/install/) with the Compose plugin
  (`docker compose version`). Podman with `podman-compose` works too.
- For HTTPS, one of: a domain pointing to a machine with ports 80 and 443 open, or a
  [Tailscale](https://tailscale.com) account. See [step 3](#3-make-the-feed-reachable-over-https).

## 1. Configure

```bash
git clone https://github.com/Arno-Dubois/AurionAgendaAPI.git
cd AurionAgendaAPI
cp .env.example .env
chmod 600 .env
echo "CALENDAR_TOKEN=$(openssl rand -hex 32)" >> .env
```

Then edit `.env` and fill in `AURION_USERNAME` and `AURION_PASSWORD`. If your password
contains `$`, a quote or a space, wrap it in single quotes: Compose would otherwise read
`$word` as a variable.

```dotenv
AURION_PASSWORD='pa$$word with spaces'
```

Every setting is described in `.env.example` and in the [README](../README.md#quick-start).
`HOST` and `PORT` are fixed inside the container; to publish the API on another port, change
`ports:` in `compose.yaml`.

> **Keeping secrets out of the environment.** Values in `.env` end up in the container's
> environment, visible to `docker inspect`. To read them from files instead (Docker
> secrets), follow the instructions at the top of
> [`deploy/compose.secrets.yaml`](../deploy/compose.secrets.yaml) and start with
> `docker compose -f compose.yaml -f deploy/compose.secrets.yaml up -d`. Any secret variable
> also accepts a `<NAME>_FILE` twin: `AURION_USERNAME_FILE`, `AURION_PASSWORD_FILE`,
> `API_TOKEN_FILE`, `CALENDAR_TOKEN_FILE`.

## 2. Start

Build the image from your checkout:

```bash
docker compose up -d --build
```

Or use the image CI publishes to `ghcr.io` (see [Publishing the image](#publishing-the-image)):

```bash
docker compose pull && docker compose up -d
```

Check that it works:

```bash
docker compose ps                                  # api … (healthy)
curl -s localhost:3000/health                      # {"status":"ok",…}
curl -s localhost:3000/v1/events/next              # logs in to Aurion
docker compose logs -f api
```

The API listens on `127.0.0.1:3000` only: it is reachable from this machine, not from the
network. A wrong password shows up as a `502` with code `INVALID_CREDENTIALS`. A
configuration mistake makes the container restart in a loop, and
`docker compose logs api` names the variable at fault.

The container runs as a non-root user on a read-only filesystem, without Linux capabilities,
limited to 256 MB of memory, with rotated logs (3 × 10 MB).

## 3. Make the feed reachable over HTTPS

Calendar apps fetch the feed from their own servers, so it has to be reachable from the
internet. Pick one option.

### Option A: a server with a domain (Caddy)

For a VPS, or a home server with ports 80 and 443 forwarded to it.

1. Create a DNS `A` (and `AAAA` for IPv6) record for a domain, say `agenda.example.org`,
   pointing to the server.
2. Add it to `.env`: `DOMAIN=agenda.example.org`
3. Start with the `https` profile:

   ```bash
   docker compose --profile https up -d
   ```

Caddy obtains and renews a Let's Encrypt certificate on its own. Your feed is at
`https://agenda.example.org/cal/<CALENDAR_TOKEN>.ics`.

Only `/cal/*` is published: everything else answers `404`, and the REST API stays on
`127.0.0.1:3000`. To publish it too, set `API_TOKEN` first, then follow the comment in
[`deploy/Caddyfile`](../deploy/Caddyfile). Caddy writes no access log, because it would contain
the feed token, and it gets no Aurion credentials.

### Option B: Tailscale Funnel (no domain, no open port)

Works behind a home router or a school network. After
[installing Tailscale](https://tailscale.com/download) on the host and enabling Funnel for
your tailnet:

```bash
sudo tailscale funnel --bg 3000
```

The feed is at `https://<machine>.<tailnet>.ts.net/cal/<CALENDAR_TOKEN>.ics`. Funnel
publishes the whole port, `/v1` included, so **set `API_TOKEN` in `.env`** first and run
`docker compose up -d` to apply it.

## 4. Subscribe

Add the HTTPS feed URL to your calendar app as described in the
[README](../README.md#calendar-subscription-ical). Google Calendar can take a few hours to
show the first events and refreshes on its own schedule.

Revoking the link: put a new `CALENDAR_TOKEN` in `.env`, run `docker compose up -d` (it
recreates the container with the new value), and subscribe again with the new URL.

## Updating

```bash
git pull && docker compose up -d --build           # from source
docker compose pull && docker compose up -d        # published image
```

To stay on a release instead of `latest`, set `AURION_AGENDA_VERSION=0.1.0` in `.env`.

Caddy is pinned to an exact version and digest in `compose.yaml`, so `docker compose pull`
does not change it. Its updates, security fixes included, come with `git pull`.

There is nothing to back up apart from `.env` (or `secrets/`): the API keeps no state. With
the `https` profile, the `caddy-data` volume holds the certificates; keep it, since Let's
Encrypt limits how often a domain can get a new one.

## Publishing the image

On every push to the default branch, CI tests the code, builds the image, runs
[`scripts/smoke-test-image.sh`](../scripts/smoke-test-image.sh) against it, then pushes it to
`ghcr.io/<owner>/aurionagendaapi` for `amd64` and `arm64`. Tags:

| Tag            | When                                       |
| -------------- | ------------------------------------------ |
| `latest`       | every push to the default branch           |
| `0.1.0`, `0.1` | a Git tag `v0.1.0`                         |
| `sha-<commit>` | every push, to roll back to an exact build |

GitHub makes a new package private. To pull it without logging in, open the package page
(_your profile_ → _Packages_) → _Package settings_ → _Change visibility_ → _Public_. The
image contains no credentials: they only come from `.env` at run time.

## Troubleshooting

| Symptom                                        | Cause and fix                                                                                          |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `api` keeps restarting                         | invalid configuration: `docker compose logs api` names the variable                                    |
| `502 INVALID_CREDENTIALS`                      | wrong login, or a `$` in the password without single quotes in `.env`                                  |
| `502 AURION_LAYOUT_CHANGED`                    | Aurion's pages changed; the error lists what was expected. Please open an issue                        |
| `503 AURION_UNAVAILABLE`                       | Aurion is down or slow; calendar apps keep their last copy and retry                                   |
| Caddy: `bind: address already in use`          | another web server holds port 80 or 443. Stop it, or put the API behind it instead of Caddy            |
| Caddy cannot get a certificate                 | the DNS record does not point to this machine yet, or ports 80/443 are not reachable from the internet |
| `AURION_PASSWORD_FILE: cannot read … (EACCES)` | the container user (uid 1000) cannot read the secret: `chmod 644 secrets/*` (the folder stays `700`)   |
| Google Calendar shows nothing                  | wait: Google can take hours. Check the URL from another network with `curl -I`                         |

## Try it without a JUNIA account

`pnpm fake-aurion` serves the recorded, anonymised responses the tests use (a whole school
year) over HTTP. Point an instance at it to try the API, the image or a calendar app
without real credentials:

```bash
pnpm install
pnpm fake-aurion                  # prints the AURION_* values to use
```

In another terminal, run `pnpm dev` with those values in `.env`. To run the image instead,
see what [`scripts/smoke-test-image.sh`](../scripts/smoke-test-image.sh) does.
