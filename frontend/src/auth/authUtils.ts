/**
 * Authentication utilities using chrome.identity.launchWebAuthFlow.
 *
 * Uses PKCE so no client secret is needed. Chrome intercepts the redirect URI
 * internally (https://<extension-id>.chromiumapp.org/) — no redirect page
 * required in the extension. Register this URI in your Entra ID app registration.
 */

import {
  getAppSettings,
  normalizeDataverseOrgUrl,
  type AppSettings,
} from "../config/appSettings";

const STORAGE_KEY = "articlebriefing.auth";
const FLOW_AUDIENCE = "https://service.flow.microsoft.com/";
// The audience ends in "/", so the v2 .default scope intentionally contains "//".
const FLOW_SCOPE = `${FLOW_AUDIENCE}/.default`;

function scopes(orgUrl: string): string[] {
  return ["openid", "profile", "offline_access", `${orgUrl}user_impersonation`];
}

function getRedirectUri(): string {
  return `https://${chrome.runtime.id}.chromiumapp.org/`;
}

export interface StoredAuth {
  orgUrl: string;
  accessToken: string;
  flowAccessToken: string;
  flowExpiresAt: number;
  flowRefreshToken?: string;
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

function validateFlowToken(token: string, tenantId: string): void {
  const claims = parseJwt(token);
  if (claims.aud !== FLOW_AUDIENCE) {
    throw new Error(
      `Power Automate returned a token for audience "${claims.aud ?? "unknown"}" instead of "${FLOW_AUDIENCE}".`
    );
  }
  if (claims.tid?.toLowerCase() !== tenantId.toLowerCase()) {
    throw new Error("The Power Automate token was issued for a different tenant.");
  }
  if (!claims.oid) {
    throw new Error("The Power Automate token does not contain the required user object ID.");
  }
}

// ── Token exchange ───────────────────────────────────────────────────────────

interface TokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  id_token?: string;
}

async function launchAuthorization(
  requestedScopes: string[],
  settings: AppSettings
): Promise<{ code: string; codeVerifier: string }> {
  const codeVerifier = generateCodeVerifier();
  const codeChallenge = await generateCodeChallenge(codeVerifier);
  const state = crypto.randomUUID();

  const authUrl = new URL(
    `https://login.microsoftonline.com/${settings.tenantId}/oauth2/v2.0/authorize`
  );
  authUrl.searchParams.set("client_id", settings.clientId);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("redirect_uri", getRedirectUri());
  authUrl.searchParams.set("scope", requestedScopes.join(" "));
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
  if (params.get("state") !== state) {
    throw new Error("Authentication response state did not match the request.");
  }

  const error = params.get("error");
  if (error) {
    throw new Error(`Auth error: ${error} — ${params.get("error_description")}`);
  }

  const code = params.get("code");
  if (!code) throw new Error("No auth code in response");
  return { code, codeVerifier };
}

async function exchangeAuthorizationCode(
  code: string,
  codeVerifier: string,
  requestedScopes: string[],
  settings: AppSettings
): Promise<TokenResponse> {
  const resp = await fetch(
    `https://login.microsoftonline.com/${settings.tenantId}/oauth2/v2.0/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: settings.clientId,
        code,
        redirect_uri: getRedirectUri(),
        code_verifier: codeVerifier,
        scope: requestedScopes.join(" "),
      }).toString(),
    }
  );

  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`Token exchange failed: ${text}`);
  }

  return resp.json() as Promise<TokenResponse>;
}

async function refreshTokens(auth: StoredAuth): Promise<StoredAuth> {
  const settings = await getAppSettings();
  if (!settings) throw new Error("Application settings are incomplete.");
  const resp = await fetch(
    `https://login.microsoftonline.com/${settings.tenantId}/oauth2/v2.0/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: settings.clientId,
        refresh_token: auth.refreshToken!,
        scope: scopes(auth.orgUrl).join(" "),
      }).toString(),
    }
  );

  if (!resp.ok) throw new Error("Token refresh failed");
  const tokens = (await resp.json()) as TokenResponse;
  return {
    ...auth,
    accessToken: tokens.access_token,
    expiresAt: Date.now() + tokens.expires_in * 1000,
    refreshToken: tokens.refresh_token ?? auth.refreshToken,
  };
}

async function requestFlowToken(
  refreshToken: string
): Promise<{ accessToken: string; expiresAt: number; refreshToken: string }> {
  const settings = await getAppSettings();
  if (!settings) throw new Error("Application settings are incomplete.");
  const resp = await fetch(
    `https://login.microsoftonline.com/${settings.tenantId}/oauth2/v2.0/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: settings.clientId,
        refresh_token: refreshToken,
        scope: FLOW_SCOPE,
      }).toString(),
    }
  );

  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(
      `Power Automate authorization failed. Add and consent a delegated Power Automate service permission for this app registration. ${text}`
    );
  }

  const tokens = (await resp.json()) as TokenResponse;
  return {
    accessToken: tokens.access_token,
    expiresAt: Date.now() + tokens.expires_in * 1000,
    refreshToken: tokens.refresh_token ?? refreshToken,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function buildStoredAuth(
  tokens: TokenResponse,
  orgUrl: string,
  fallbackRefreshToken?: string
): StoredAuth {
  if (!tokens.id_token) throw new Error("Entra ID did not return an ID token.");
  const claims = parseJwt(tokens.id_token);
  return {
    orgUrl,
    accessToken: tokens.access_token,
    flowAccessToken: "",
    flowExpiresAt: 0,
    flowRefreshToken: undefined,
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
export async function signIn(orgUrlInput: string): Promise<StoredAuth> {
  const settings = await getAppSettings();
  if (!settings) throw new Error("Configure the application before signing in.");
  const orgUrl = normalizeDataverseOrgUrl(orgUrlInput);
  const dataverseScopes = scopes(orgUrl);
  const dataverseAuthorization = await launchAuthorization(dataverseScopes, settings);
  const dataverseTokens = await exchangeAuthorizationCode(
    dataverseAuthorization.code,
    dataverseAuthorization.codeVerifier,
    dataverseScopes,
    settings
  );
  const auth = buildStoredAuth(dataverseTokens, orgUrl);
  if (!auth.refreshToken) {
    throw new Error("Entra ID did not return a Dataverse refresh token.");
  }

  const flowScopes = ["openid", "profile", "offline_access", FLOW_SCOPE];
  const flowAuthorization = await launchAuthorization(flowScopes, settings);
  const flowTokens = await exchangeAuthorizationCode(
    flowAuthorization.code,
    flowAuthorization.codeVerifier,
    flowScopes,
    settings
  );
  validateFlowToken(flowTokens.access_token, settings.tenantId);
  const storedAuth = {
    ...auth,
    flowAccessToken: flowTokens.access_token,
    flowExpiresAt: Date.now() + flowTokens.expires_in * 1000,
    flowRefreshToken: flowTokens.refresh_token,
  };
  await chrome.storage.local.set({ [STORAGE_KEY]: storedAuth });
  await chrome.storage.local.remove("articlebriefing.selectedCart");
  return storedAuth;
}

/**
 * Return a valid cached auth, silently refreshing the access token if needed.
 * Returns null if the user needs to sign in interactively.
 */
export async function getStoredAuth(): Promise<StoredAuth | null> {
  const result = await chrome.storage.local.get(STORAGE_KEY);
  const auth = result[STORAGE_KEY] as StoredAuth | undefined;
  if (!auth?.orgUrl || !auth.flowAccessToken) {
    if (auth) await chrome.storage.local.remove(STORAGE_KEY);
    return null;
  }

  // Still valid (with 5-minute buffer)
  if (auth.expiresAt > Date.now() + 5 * 60 * 1000) return auth;

  // Attempt silent refresh
  if (auth.refreshToken) {
    try {
      const refreshed = await refreshTokens(auth);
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

export async function getFlowAccessToken(): Promise<string> {
  const auth = await getStoredAuth();
  if (!auth?.flowRefreshToken) {
    throw new Error("Your Power Automate session has expired. Sign in again.");
  }

  const settings = await getAppSettings();
  if (!settings) throw new Error("Application settings are incomplete.");

  if (auth.flowExpiresAt > Date.now() + 5 * 60 * 1000) {
    try {
      validateFlowToken(auth.flowAccessToken, settings.tenantId);
      return auth.flowAccessToken;
    } catch {
      // Refresh tokens issued before the exact Flow audience fix.
    }
  }

  const flowToken = await requestFlowToken(auth.flowRefreshToken);
  validateFlowToken(flowToken.accessToken, settings.tenantId);
  const refreshed = {
    ...auth,
    flowAccessToken: flowToken.accessToken,
    flowExpiresAt: flowToken.expiresAt,
    flowRefreshToken: flowToken.refreshToken,
  };
  await chrome.storage.local.set({ [STORAGE_KEY]: refreshed });
  return refreshed.flowAccessToken;
}
