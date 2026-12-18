import { afterAll, beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { claimAdmin, markConfigured, rpc, startServer, type Server } from "./harness";

// auth.ts derives the session secret from ENCRYPTION_KEY at module load, so
// importing it for one constant needs a key in this process — separate from the
// one the spawned server generates for itself. Imported dynamically because the
// variable has to be set first.
process.env.ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
const { DEFAULT_MAX_OAUTH_CLIENTS } = await import("~/server/auth");

/**
 * The cap on anonymous dynamic client registration.
 *
 * DCR is open by design — connectors self-register, and demanding a credential
 * first would defeat the point. That makes it the only unauthenticated write on
 * this server, and this cap the only thing between a stranger and an unbounded
 * number of rows.
 *
 * The rows are seeded directly rather than registered over HTTP, and that is
 * the whole difficulty of testing this. Better Auth rate-limits /api/auth/* at
 * around twenty requests, so a loop trying to reach fifty is refused at twenty
 * by something else entirely — with the message "Too many requests. Please try
 * again later." A first version of this test did exactly that, asserted
 * /too many/i, and passed while the cap was commented out. Seeding to the limit
 * and sending one request tests the cap and only the cap, and the assertion
 * below names its wording rather than matching anything that sounds similar.
 */

let server: Server;

beforeAll(async () => {
  server = await startServer();
}, 60_000);

afterAll(async () => {
  await server.stop();
});

/** Fill the client table to `count` rows, bypassing HTTP and its rate limit. */
async function seedClients(count: number, s: Server = server) {
  const { default: Database } = await import("better-sqlite3");
  const db = new Database(path.join(s.dataDir, "app.sqlite"));
  const insert = db.prepare(
    `INSERT INTO "oauthClient" (id, clientId, redirectUris, disabled, createdAt, updatedAt, name)
     VALUES (?, ?, ?, 0, ?, ?, ?)`,
  );
  // Recent, so the pruning step that runs before the count cannot remove them:
  // it only evicts unused clients older than a day.
  const now = new Date().toISOString();
  const many = db.transaction(() => {
    for (let i = 0; i < count; i++) {
      insert.run(
        `seed-${i}`,
        `seed-client-${i}`,
        "https://example.com/cb",
        now,
        now,
        `seed ${i}`,
      );
    }
  });
  many();
  db.close();
}

function register(name: string, s: Server = server) {
  return fetch(`${s.url}/api/auth/oauth2/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: s.url },
    body: JSON.stringify({
      client_name: name,
      redirect_uris: ["https://example.com/cb"],
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
}

describe("anonymous client registration", () => {
  it("is allowed on an instance with room", async () => {
    // First, and on a nearly empty table: a cap that refused everything would
    // satisfy the test below and break every connector.
    expect((await register("first")).status).toBe(201);
  });

  it("is refused once the instance is full", async () => {
    await seedClients(DEFAULT_MAX_OAUTH_CLIENTS);

    const res = await register("one-too-many");
    expect(res.status).toBe(429);
    // The cap's own wording. Matching /too many/i instead would also accept the
    // rate limiter's "Too many requests", which is what made the first version
    // of this test pass with the cap removed.
    expect(JSON.stringify(await res.json())).toMatch(/too many registered oauth clients/i);
  }, 60_000);
});

describe("MAX_OAUTH_CLIENTS (#29)", () => {
  it("moves the cap, says what to do at it, and shows it on the Security tab", async () => {
    const small = await startServer({ MAX_OAUTH_CLIENTS: "10" });
    try {
      // The first registration creates Better Auth's tables; seeding first
      // would find none.
      expect((await register("first", small)).status).toBe(201);
      await seedClients(8, small);
      expect((await register("tenth", small)).status).toBe(201);

      const res = await register("eleventh", small);
      expect(res.status).toBe(429);
      const message = JSON.stringify(await res.json());
      expect(message).toMatch(/too many registered oauth clients on this instance \(limit 10\)/i);
      expect(message).toContain("Status tab");
      expect(message).toContain("MAX_OAUTH_CLIENTS");

      const cookie = await claimAdmin(small);
      await markConfigured(small);
      const page = await rpc(small, "getSecurityPage", [], cookie);
      expect((page.body.result as { maxOAuthClients: number }).maxOAuthClients).toBe(10);
    } finally {
      await small.stop();
    }
  }, 60_000);

  it("ignores a value that would lock registration out, and keeps the default", async () => {
    const locked = await startServer({ MAX_OAUTH_CLIENTS: "0" });
    try {
      expect((await register("still-allowed", locked)).status).toBe(201);
      const cookie = await claimAdmin(locked);
      await markConfigured(locked);
      const page = await rpc(locked, "getSecurityPage", [], cookie);
      expect((page.body.result as { maxOAuthClients: number }).maxOAuthClients).toBe(DEFAULT_MAX_OAUTH_CLIENTS);
    } finally {
      await locked.stop();
    }
  }, 60_000);
});
