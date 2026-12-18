import { createMiddleware } from "@solidjs/start/middleware";
import { ensureSyncStarted } from "./server/sync";
import { ensureIndexerStarted } from "./server/vault/indexer";
import { ensureMaintenanceScheduled } from "./server/maintenance";
import { discoveryEndpoint } from "./server/discovery";
import { pageAccess } from "./server/pages";
import { announceResetFlow } from "./server/reset";
import { applySecurityHeaders } from "./server/headers";

function redirectTo(path: string): Response {
  return new Response(null, { status: 302, headers: { Location: path } });
}

// Routes that legitimately exist under /api. Anything else under /api — and
// any JSON-shaped request to an unknown path — must fail loudly.
const API_PREFIXES = ["/api/health", "/api/mcp", "/api/auth/", "/api/rpc/", "/api/attachment"];

function isKnownApiPath(pathname: string): boolean {
  return API_PREFIXES.some((p) => (p.endsWith("/") ? pathname.startsWith(p) : pathname === p));
}

// SolidStart's catch-all serves the SPA shell for unmatched routes, so a client
// that POSTs to a slightly wrong URL (/mcp instead of /api/mcp, say) previously
// got 200 + HTML and had to guess why its JSON parse failed. Return an explicit
// 404 JSON instead, so a misconfigured endpoint is obvious rather than
// surfacing as mangled client-side errors.
function notFoundJson(pathname: string): Response {
  return new Response(
    JSON.stringify({
      error: "not_found",
      message: `No API endpoint at ${pathname}. The MCP endpoint is /api/mcp.`,
    }),
    { status: 404, headers: { "Content-Type": "application/json" } },
  );
}

// Codex 0.146.0 requires the RFC 9207 `iss` authorization-response parameter
// whenever the AS metadata advertises support for it, but then fails to read
// the `iss` it is sent (verified: even a callback with `iss` present is
// rejected as "missing required issuer"). We DO send `iss` on every response;
// dropping the advertised flag makes compliant clients stop requiring it,
// working around the Codex bug without weakening anything for our single-AS,
// single-user model. Remove once Codex fixes its iss parsing.
async function stripIssParamSupport(res: Response): Promise<Response> {
  try {
    const data = await res.json();
    delete (data as Record<string, unknown>).authorization_response_iss_parameter_supported;
    return new Response(JSON.stringify(data), {
      status: res.status,
      headers: { "Content-Type": "application/json" },
    });
  } catch {
    return res;
  }
}

export default createMiddleware({
  // Every response, pages and APIs alike; a route that set its own header
  // keeps it. See server/headers.ts.
  onBeforeResponse: [
    (event) => {
      applySecurityHeaders(event.request, event.response.headers);
    },
  ],
  onRequest: [
    async (event) => {
      // Idempotent: restarts the sync daemon after a server (re)boot, and warms
      // the vault index in the background so the first MCP call doesn't pay for
      // a full-vault scan.
      ensureSyncStarted();
      ensureIndexerStarted();
      // The daily sweep of expired auth rows (#3).
      ensureMaintenanceScheduled();
      // Prints the reset PIN on the first request after a boot, when armed.
      announceResetFlow();

      const url = new URL(event.request.url);
      // Default closed — see server/pages.ts. A route added without being
      // listed as public is protected, rather than open until noticed.
      const access = pageAccess(url.pathname);

      // Unknown /api/* path, or a JSON-shaped request to a non-page path.
      if (url.pathname.startsWith("/api/") && !isKnownApiPath(url.pathname)) {
        return notFoundJson(url.pathname);
      }
      if (!url.pathname.startsWith("/api/") && !url.pathname.startsWith("/.well-known/")) {
        const accept = event.request.headers.get("accept") ?? "";
        const ctype = event.request.headers.get("content-type") ?? "";
        const wantsJson = ctype.includes("application/json") || accept.includes("application/json");
        // Real page routes are never bogus API paths, whatever they're posted
        // with. (Server-function RPC goes to /_server as text/plain, so it
        // doesn't reach this check at all.)
        if (wantsJson && access === "not-a-page" && event.request.method !== "GET") {
          return notFoundJson(url.pathname);
        }
      }

      // Gate authenticated pages here rather than inside the page's data
      // loader: a redirect thrown from within createResource is swallowed by
      // Solid and surfaces as a 500 instead of a redirect. The server
      // functions still call requireAdmin() themselves — this is the
      // navigation-level guard, not the security boundary.
      if (access === "protected") {
        const { auth, isSetupComplete, runAuthMigrations } = await import("./server/auth");
        await runAuthMigrations();
        if (!(await isSetupComplete())) return redirectTo("/setup");
        const session = await auth.api.getSession({ headers: event.request.headers });
        if (!session) return redirectTo("/login");
        // The admin account is created at wizard step 1, so "an admin exists"
        // isn't the same as "the wizard finished". Send a signed-in admin whose
        // vault isn't linked yet back to the wizard, rather than rendering tabs
        // that have no vault behind them.
        const { getSetting } = await import("./server/db");
        if (getSetting("vault_configured") !== "true") return redirectTo("/setup");
      }

      // OAuth discovery endpoints live under /.well-known/, which the file
      // router doesn't serve — handle them here. The path list lives in
      // server/discovery.ts so it can be tested.
      const discovery = discoveryEndpoint(url.pathname);
      if (discovery === "auth-server") {
        const { oauthProviderAuthServerMetadata } = await import("@better-auth/oauth-provider");
        const { auth, runAuthMigrations } = await import("./server/auth");
        await runAuthMigrations();
        return stripIssParamSupport(await oauthProviderAuthServerMetadata(auth)(event.request));
      }
      if (discovery === "openid") {
        const { oauthProviderOpenIdConfigMetadata } = await import("@better-auth/oauth-provider");
        const { auth, runAuthMigrations } = await import("./server/auth");
        await runAuthMigrations();
        return stripIssParamSupport(await oauthProviderOpenIdConfigMetadata(auth)(event.request));
      }
      if (discovery === "protected-resource") {
        const { env } = await import("./server/env");
        return new Response(
          JSON.stringify({
            resource: `${env.baseUrl}/api/mcp`,
            authorization_servers: [`${env.baseUrl}/api/auth`],
            // Only what this resource actually gates on. The MCP spec says a
            // protected resource SHOULD NOT advertise offline_access, since a
            // refresh token is not a resource requirement — a client that wants
            // one asks for it off the *authorization server's* metadata, which
            // still offers it. openid goes for the same reason: it authenticates
            // a user, it does not grant access to a vault.
            //
            // Not cosmetic. Codex prefers server-advertised scopes over its own
            // config, so anything listed here is what it asks a user to approve.
            scopes_supported: ["vault:read", "vault:write"],
            bearer_methods_supported: ["header"],
          }),
          { headers: { "Content-Type": "application/json" } },
        );
      }
    },
  ],
});
