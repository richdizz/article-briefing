/**
 * Authentication utilities using chrome.identity.launchWebAuthFlow.
 *
 * Uses PKCE so no client secret is needed. Chrome intercepts the redirect URI
 * internally (https://<extension-id>.chromiumapp.org/) — no redirect page
 * required in the extension. Register this URI in your Entra ID app registration.
 */

const CLIENT_ID = process.env.AUTH_CLIENT_ID as string;
const TENANT_ID = process.env.AUTH_TENANT_ID as string;

// Scopes for the PKCE auth flow. The API scope ensures the access token is
// issued for the ArticleBriefing API (aud = CLIENT_ID) rather than MS Graph,
// which is what auth.py's ENTRA_CLIENT_ID audience check expects.
// User.Read is not needed — user info (name, email) comes from the id_token.
const SCOPES = ["openid", "profile", "offline_access", `api://${CLIENT_ID}/access_as_user`];
const STORAGE_KEY = "articlebriefing.auth";

function getRedirectUri(): string {
  return `https://${chrome.runtime.id}.chromiumapp.org/`;
}

export interface StoredAuth {
  accessToken: string;
  refreshToken?: string;
  idToken: string;
  expiresAt: number; // ms since epoch
  account: {
    homeAccountId: string;
    username: string;
    name: string;
  };
}

// ── PKCE helpers ────────────────────────────────────────────────────────────

function generateCodeVerifier(): string {
  const array = new Uint8Array(32);
  crypto.getRandomValues(array);
  return btoa(String.fromCharCode(...array))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=/g, "");
}

async function generateCodeChallenge(verifier: string): Promise<string> {
  const data = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=/g, "");
}

function parseJwt(token: string): Record<string, string> {
  const base64 = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(atob(base64));
}

// ── Token exchange ───────────────────────────────────────────────────────────

async function exchangeCodeForTokens(
  code: string,
  codeVerifier: string
): Promise<StoredAuth> {
  const resp = await fetch(
    `https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: CLIENT_ID,
        code,
        redirect_uri: getRedirectUri(),
        code_verifier: codeVerifier,
      }).toString(),
    }
  );

  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`Token exchange failed: ${text}`);
  }

  const tokens = await resp.json();
  return buildStoredAuth(tokens);
}

async function refreshTokens(refreshToken: string): Promise<StoredAuth> {
  const resp = await fetch(
    `https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: CLIENT_ID,
        refresh_token: refreshToken,
        scope: SCOPES.join(" "),
      }).toString(),
    }
  );

  if (!resp.ok) throw new Error("Token refresh failed");
  const tokens = await resp.json();
  return buildStoredAuth(tokens, refreshToken);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function buildStoredAuth(tokens: any, fallbackRefreshToken?: string): StoredAuth {
  const claims = parseJwt(tokens.id_token);
  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token ?? fallbackRefreshToken,
    idToken: tokens.id_token,
    expiresAt: Date.now() + tokens.expires_in * 1000,
    account: {
      homeAccountId: claims.oid ?? claims.sub ?? "",
      username: claims.preferred_username ?? claims.upn ?? claims.email ?? "",
      name: claims.name ?? "",
    },
  };
}

// ── Public API ───────────────────────────────────────────────────────────────

/** Launch interactive sign-in via chrome.identity.launchWebAuthFlow (PKCE). */
export async function signIn(): Promise<StoredAuth> {
  const codeVerifier = generateCodeVerifier();
  const codeChallenge = await generateCodeChallenge(codeVerifier);
  const state = crypto.randomUUID();

  const authUrl = new URL(
    `https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0/authorize`
  );
  authUrl.searchParams.set("client_id", CLIENT_ID);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("redirect_uri", getRedirectUri());
  authUrl.searchParams.set("scope", SCOPES.join(" "));
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("nonce", crypto.randomUUID());
  authUrl.searchParams.set("code_challenge", codeChallenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("response_mode", "query");

  const responseUrl = await new Promise<string>((resolve, reject) => {
    chrome.identity.launchWebAuthFlow(
      { url: authUrl.toString(), interactive: true },
      (url) => {
        if (chrome.runtime.lastError || !url) {
          reject(new Error(chrome.runtime.lastError?.message ?? "No response URL"));
        } else {
          resolve(url);
        }
      }
    );
  });

  const params = new URL(responseUrl).searchParams;
  const error = params.get("error");
  if (error) {
    throw new Error(`Auth error: ${error} — ${params.get("error_description")}`);
  }

  const code = params.get("code");
  if (!code) throw new Error("No auth code in response");

  const auth = await exchangeCodeForTokens(code, codeVerifier);
  await chrome.storage.local.set({ [STORAGE_KEY]: auth });
  return auth;
}

/**
 * Return a valid cached auth, silently refreshing the access token if needed.
 * Returns null if the user needs to sign in interactively.
 */
export async function getStoredAuth(): Promise<StoredAuth | null> {
  const result = await chrome.storage.local.get(STORAGE_KEY);
  const auth = result[STORAGE_KEY] as StoredAuth | undefined;
  if (!auth) return null;

  // Still valid (with 5-minute buffer)
  if (auth.expiresAt > Date.now() + 5 * 60 * 1000) return auth;

  // Attempt silent refresh
  if (auth.refreshToken) {
    try {
      const refreshed = await refreshTokens(auth.refreshToken);
      await chrome.storage.local.set({ [STORAGE_KEY]: refreshed });
      return refreshed;
    } catch {
      // Refresh failed — user must sign in interactively
    }
  }

  await chrome.storage.local.remove(STORAGE_KEY);
  return null;
}

/** Clear stored auth (sign out). */
export async function signOut(): Promise<void> {
  await chrome.storage.local.remove(STORAGE_KEY);
}
