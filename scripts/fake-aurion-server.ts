/**
 * Serves the recorded, anonymised Aurion responses over HTTP, so the API, the Docker image or
 * a calendar subscription can be tried without a JUNIA account (and without sending a single
 * request to the real Aurion). It answers with the recorded 2026–2027 school year.
 *
 *   pnpm fake-aurion                 # http://127.0.0.1:8080, prints the login to use
 *   HOST=0.0.0.0 PORT=9000 pnpm fake-aurion
 *
 * It is the same `FakeAurion` the integration tests use, behind a real HTTP server.
 */
import { createServer, type IncomingMessage } from "node:http";
import {
  BASE_URL,
  FakeAurion,
  VALID_PASSWORD,
  VALID_USERNAME,
} from "../test/support/FakeAurion.js";
import { fixture } from "../test/support/fixtures.js";

const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? "8080");

const aurion = new FakeAurion();
aurion.planningEventsXml = fixture("planning-year.xml");

async function toRequestInit(request: IncomingMessage): Promise<RequestInit> {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (typeof value === "string") headers.set(name, value);
  }
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const body = Buffer.concat(chunks).toString("utf8");
  return { method: request.method ?? "GET", headers, ...(body === "" ? {} : { body }) };
}

const server = createServer((request, reply) => {
  void (async () => {
    const response = await aurion.fetch(
      new URL(request.url ?? "/", BASE_URL),
      await toRequestInit(request),
    );
    // The recorded responses only keep what a test needs; drop them as we go.
    aurion.requests.length = 0;

    const origin = `http://${request.headers.host ?? `${host}:${String(port)}`}`;
    const headers: Record<string, string | string[]> = {};
    response.headers.forEach((value, name) => {
      // Absolute redirects point to the recorded host: send them back here instead.
      if (name !== "set-cookie") headers[name] = value.replace(BASE_URL.origin, origin);
    });
    const cookies = response.headers.getSetCookie();
    if (cookies.length > 0) headers["set-cookie"] = cookies;

    reply.writeHead(response.status, headers);
    reply.end(Buffer.from(await response.arrayBuffer()));
    console.log(`${request.method ?? "GET"} ${request.url ?? "/"} → ${String(response.status)}`);
  })().catch((error: unknown) => {
    console.error(error);
    reply.destroy();
  });
});

server.listen(port, host, () => {
  console.log(`Fake Aurion on http://${host}:${String(port)}. Point the API at it with:

  AURION_BASE_URL=http://${host}:${String(port)}
  AURION_USERNAME=${VALID_USERNAME}
  AURION_PASSWORD='${VALID_PASSWORD}'
`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close();
    server.closeAllConnections();
  });
}
