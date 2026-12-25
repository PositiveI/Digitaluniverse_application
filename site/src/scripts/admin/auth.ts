// Login of the admin (AD-21, E04-REQ-24): Cognito hosted UI with the authorization code flow and PKCE,
// public client without secret. State, code verifier and return path live in sessionStorage only, as does
// the access token and the display claims of the ID token (e-mail, user name; Story 2.4); no cookie, no
// persistent browser storage. Pure functions first, browser code below.

/** Values from /admin/config.json (written by the deploy, infra/lib/web-stage.ts). */
export interface AdminConfig {
  readonly region: string;
  readonly userPoolId: string;
  readonly clientId: string;
  /** Base URL of the Cognito domain, e.g. https://du-test-admin-123.auth.eu-central-1.amazoncognito.com. */
  readonly authDomain: string;
}

export const TOKEN_KEY = 'du-admin-token';
export const LOGIN_KEY = 'du-admin-login';
/** Display claims of the ID token (e-mail, Cognito user name); the ID token itself is not kept. */
export const USER_KEY = 'du-admin-user';

/** Who is signed in, for the display of «by» in the product log (Story 2.4 deviation 5). */
export interface UserClaims {
  readonly username?: string;
  readonly email?: string;
}

/**
 * Reads `email` and `cognito:username` from the payload of an ID token (no signature check: display only;
 * the API checks the access token). Undefined when the token is not a JWT.
 */
export function idTokenClaims(idToken: unknown): UserClaims | undefined {
  if (typeof idToken !== 'string') return undefined;
  const part = idToken.split('.')[1];
  if (!part) return undefined;
  try {
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=');
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const claims = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    if (typeof claims !== 'object' || claims === null) return undefined;
    const c = claims as Record<string, unknown>;
    const username = c['cognito:username'] ?? c.username;
    return {
      ...(typeof username === 'string' && username !== '' ? { username } : {}),
      ...(typeof c.email === 'string' && c.email !== '' ? { email: c.email } : {}),
    };
  } catch {
    return undefined;
  }
}

export function parseUser(text: string | null): UserClaims {
  if (!text) return {};
  try {
    const u = JSON.parse(text) as Record<string, unknown>;
    return {
      ...(typeof u.username === 'string' ? { username: u.username } : {}),
      ...(typeof u.email === 'string' ? { email: u.email } : {}),
    };
  } catch {
    return {};
  }
}

export function parseConfig(data: unknown): AdminConfig | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const c = data as Record<string, unknown>;
  const fields = ['region', 'userPoolId', 'clientId', 'authDomain'] as const;
  if (!fields.every((f) => typeof c[f] === 'string' && c[f] !== '')) return undefined;
  if (!/^https:\/\/[a-z0-9.-]+$/.test(c.authDomain as string)) return undefined;
  return { region: c.region as string, userPoolId: c.userPoolId as string, clientId: c.clientId as string, authDomain: c.authDomain as string };
}

export function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Random string for state and code verifier (43+ characters, RFC 7636). */
export function randomString(byteLength = 32): string {
  return base64url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

/** S256 code challenge of a verifier. */
export async function codeChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

/** redirect_uri: always <origin>/admin/, as registered on the app client. */
export function redirectUri(origin: string): string {
  return `${origin}/admin/`;
}

export function authorizeUrl(config: AdminConfig, redirect: string, state: string, challenge: string): string {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: config.clientId,
    redirect_uri: redirect,
    scope: 'openid',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  return `${config.authDomain}/oauth2/authorize?${params}`;
}

export function tokenRequest(config: AdminConfig, code: string, verifier: string, redirect: string): { url: string; body: URLSearchParams } {
  return {
    url: `${config.authDomain}/oauth2/token`,
    body: new URLSearchParams({ grant_type: 'authorization_code', client_id: config.clientId, code, redirect_uri: redirect, code_verifier: verifier }),
  };
}

export function logoutUrl(config: AdminConfig, redirect: string): string {
  return `${config.authDomain}/logout?${new URLSearchParams({ client_id: config.clientId, logout_uri: redirect })}`;
}

export interface StoredToken {
  readonly accessToken: string;
  /** Epoch milliseconds. */
  readonly expiresAt: number;
}

export interface PendingLogin {
  readonly state: string;
  readonly verifier: string;
  readonly returnTo: string;
}

export function parseToken(text: string | null, now: number): StoredToken | undefined {
  if (!text) return undefined;
  try {
    const t = JSON.parse(text) as Partial<StoredToken>;
    if (typeof t.accessToken !== 'string' || typeof t.expiresAt !== 'number') return undefined;
    // One minute of margin: a token about to expire counts as expired.
    return t.expiresAt - 60_000 > now ? (t as StoredToken) : undefined;
  } catch {
    return undefined;
  }
}

export function parsePendingLogin(text: string | null): PendingLogin | undefined {
  if (!text) return undefined;
  try {
    const p = JSON.parse(text) as Partial<PendingLogin>;
    if (typeof p.state !== 'string' || typeof p.verifier !== 'string' || typeof p.returnTo !== 'string') return undefined;
    return p as PendingLogin;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------------------------------------
// Browser

export function storedToken(): StoredToken | undefined {
  return parseToken(sessionStorage.getItem(TOKEN_KEY), Date.now());
}

/** Starts the login: remembers state, verifier and the requested admin path, then opens the Cognito page. */
export async function startLogin(config: AdminConfig, returnTo: string): Promise<void> {
  const state = randomString(16);
  const verifier = randomString(48);
  const pending: PendingLogin = { state, verifier, returnTo };
  sessionStorage.setItem(LOGIN_KEY, JSON.stringify(pending));
  sessionStorage.removeItem(TOKEN_KEY);
  location.assign(authorizeUrl(config, redirectUri(location.origin), state, await codeChallenge(verifier)));
}

/**
 * Finishes the login on /admin/?code=…&state=…: checks the state, exchanges the code for tokens and keeps
 * only the access token. Returns the path to open next, or undefined when the answer was not valid.
 */
export async function finishLogin(config: AdminConfig, params: URLSearchParams): Promise<string | undefined> {
  const pending = parsePendingLogin(sessionStorage.getItem(LOGIN_KEY));
  sessionStorage.removeItem(LOGIN_KEY);
  const code = params.get('code');
  if (!pending || !code || params.get('state') !== pending.state) return undefined;
  const request = tokenRequest(config, code, pending.verifier, redirectUri(location.origin));
  const response = await fetch(request.url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: request.body,
  });
  if (!response.ok) return undefined;
  const data = (await response.json()) as { access_token?: unknown; expires_in?: unknown; id_token?: unknown };
  if (typeof data.access_token !== 'string') return undefined;
  const expiresIn = typeof data.expires_in === 'number' ? data.expires_in : 3600;
  const token: StoredToken = { accessToken: data.access_token, expiresAt: Date.now() + expiresIn * 1000 };
  sessionStorage.setItem(TOKEN_KEY, JSON.stringify(token));
  const claims = idTokenClaims(data.id_token);
  if (claims) sessionStorage.setItem(USER_KEY, JSON.stringify(claims));
  else sessionStorage.removeItem(USER_KEY);
  return pending.returnTo;
}

/** The signed-in operator as far as known (empty before the first login with an ID token). */
export function storedUser(): UserClaims {
  return parseUser(sessionStorage.getItem(USER_KEY));
}

/** Abmelden: empties sessionStorage and ends the Cognito session. */
export function logout(config: AdminConfig): void {
  sessionStorage.clear();
  location.assign(logoutUrl(config, redirectUri(location.origin)));
}
