import { getDpopJktFromPayload, verifyJwsAccessToken } from "better-auth/oauth2";
import type { JWTPayload } from "jose";
import { auth } from "../auth";
import { env } from "../env";
import { serveMcp } from "./http";
import { accessFromScopes, bearerToken, oauthClientExists } from "./auth";

function scopesFromJwt(jwt: JWTPayload): string[] {
  if (typeof jwt.scope === "string") return jwt.scope.split(" ").filter(Boolean);
  if (Array.isArray(jwt.scopes)) return jwt.scopes.filter((s): s is string => typeof s === "string");
  return [];
}

/**
 * 401 for a token this endpoint will not honour. The route turns any 401 from
 * here into its own challenge response, so the client is told to authenticate
 * again rather than left guessing — which, after a revoke, is exactly what it
 * should do.
 */
function refused(message: string): Response {
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message }, id: null }),
    { status: 401, headers: { "Content-Type": "application/json" } },
  );
}

// Verified locally against our own signing keys: this server is both the
// authorization server and the resource server.
//
// The keys come from Better Auth in-process, not over HTTP. Verification used
// to fetch `${BASE_URL}/api/auth/jwks`, and BASE_URL is the *public* address,
// so every cache miss (one every five minutes) left through whatever stands in
// front of the server — Railway's edge, a tunnel, a reverse proxy — and came
// back in. Any hiccup on that trip threw, verify() turned the throw into null,
// and a valid token got a 401: the one answer that makes a client discard its
// grant and ask the person to reconnect (#68). Reading the keys in-process has
// no network, port or bind address to go wrong.
//
// The cache key is a module-level constant so the verifier keeps its
// five-minute cache, refetching early only when a token names a key it does
// not have yet, as after a rotation.
const JWKS_CACHE_KEY = {};
const localJwks = async () => auth.api.getJwks();

async function verify(token: string): Promise<JWTPayload | null> {
  try {
    const payload = await verifyJwsAccessToken(token, {
      jwksFetch: localJwks,
      jwksCacheKey: JWKS_CACHE_KEY,
      verifyOptions: {
        // Matches the oauth-provider's issuer: baseURL + basePath.
        issuer: `${env.baseUrl}/api/auth`,
        // The two identifiers declared as resources in auth.ts — both name
        // this one endpoint — kept in step with that list.
        audience: [env.baseUrl, `${env.baseUrl}/api/mcp`],
      },
    });
    // The provider's verifyBearerToken, which this replaces, refused a token
    // bound to a DPoP key: such a token is only valid with a proof this
    // endpoint does not check. Kept, so the swap loosens nothing.
    if (getDpopJktFromPayload(payload)) return null;
    return payload;
  } catch {
    return null;
  }
}

// Returns a Response when the request carries a bearer token (valid → MCP
// response; invalid → 401), or null when there is no token at all so the
// caller can fall through.
export async function handleMcpWithOAuth(request: Request): Promise<Response | null> {
  const token = bearerToken(request);
  if (!token) return null;
  const jwt = await verify(token);
  if (!jwt) return refused("Unauthorized");

  // Signature, issuer and audience are what the verifier checked, which is
  // what a JWT is for — and it meant a revoked connector kept working until
  // its token expired an hour later, because nothing asked whether the client
  // was still there. The admin UI said access had ended; the endpoint
  // disagreed. So the client is looked up on every call.
  //
  // Which claim carries the client id depends on where you look, so both are
  // accepted: a decoded access token shows `azp`, and the 1.6 handler used to
  // put `client_id` in the payload it handed on. A token carrying neither is
  // refused rather than given the benefit of a claim it does not have; if a
  // provider release renames both, every request fails closed and the
  // revocation test says so immediately, which is the right way round.
  const clientId = jwt.client_id ?? jwt.azp;
  if (typeof clientId !== "string" || !oauthClientExists(clientId)) {
    return refused("This connector's access has been revoked.");
  }

  return serveMcp(request, accessFromScopes(scopesFromJwt(jwt), `oauth:${clientId}`));
}
