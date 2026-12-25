import { jwtDecode } from "jwt-decode";

export const AUTH_TOKEN_STORAGE_KEY = "authToken";
const AUTH_CHANNEL_NAME = "raspix_auth_sync_v1";
const LOGOUT_MARKER_KEY = "raspix_auth_logout_v1";
const CLOCK_SKEW_KEY = "raspix_clock_skew_v1";
const MIN_CLOCK_SKEW_MS = 60_000;

export interface AuthSessionPayload {
  token: string;
  uid: string;
  email: string | null;
  displayName: string | null;
  isAdmin: boolean;
  expiresAt: number;
  issuedAt: number;
}

export type AuthSyncMessage =
  | {
      type: "AUTH_RENEWED";
      senderId: string;
      requestId?: string;
      payload: AuthSessionPayload;
    }
  | {
      type: "SYNC_RESPONSE";
      senderId: string;
      payload: AuthSessionPayload;
    }
  | {
      type: "SYNC_REQUEST";
      senderId: string;
    }
  | {
      type: "TOKEN_REFRESH_REQUEST";
      senderId: string;
      requestId: string;
    }
  | {
      type: "AUTH_LOGOUT";
      senderId: string;
      payload: { uid: string | null };
    };

export interface DecodedTokenClaims {
  uid: string | null;
  email: string | null;
  isAdmin: boolean;
  expiresAt: number;
  issuedAt: number;
}

const createTabId = (): string => {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `tab_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
};

export const TAB_ID = createTabId();

let channelInstance: BroadcastChannel | null = null;

function getChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === "undefined") {
    return null;
  }
  if (!channelInstance) {
    channelInstance = new BroadcastChannel(AUTH_CHANNEL_NAME);
  }
  return channelInstance;
}

/**
 * Safely decode a Firebase JWT without throwing on malformed values.
 */
export function decodeAuthToken(token: string | null | undefined): DecodedTokenClaims | null {
  if (!token) return null;
  try {
    const decoded = jwtDecode<{
      user_id?: string;
      sub?: string;
      email?: string;
      admin?: boolean;
      exp?: number;
      iat?: number;
    }>(token);
    const expiresAt = typeof decoded.exp === "number" ? decoded.exp * 1000 : 0;
    return {
      uid: decoded.user_id || decoded.sub || null,
      email: decoded.email ?? null,
      isAdmin: Boolean(decoded.admin),
      expiresAt,
      issuedAt: typeof decoded.iat === "number" ? decoded.iat * 1000 : 0,
    };
  } catch {
    return null;
  }
}

// How far this computer's clock is ahead of the token issuer's (negative when behind).
let clockSkewMs = 0;

/** Call only with a token that was issued just now; a cached token would overstate the skew. */
export function recordClockSkew(justIssuedToken: string): void {
  const issuedAt = decodeAuthToken(justIssuedToken)?.issuedAt;
  if (!issuedAt) return;
  const skew = Date.now() - issuedAt;
  clockSkewMs = Math.abs(skew) >= MIN_CLOCK_SKEW_MS ? skew : 0;
  try {
    localStorage.setItem(CLOCK_SKEW_KEY, String(clockSkewMs));
  } catch {
    // Ignore storage access errors in restricted browsing modes
  }
}

/** Current time corrected for a wrong local clock, for comparing with token expiry. */
export function serverNow(): number {
  try {
    const stored = Number(localStorage.getItem(CLOCK_SKEW_KEY) ?? clockSkewMs);
    if (Number.isFinite(stored)) clockSkewMs = stored;
  } catch {
    // Fall back to the in-memory value
  }
  return Date.now() - clockSkewMs;
}

let logoutMarker = "";

/** Changes on every logout in any tab, so async work can tell that a logout happened meanwhile. */
export function getLogoutMarker(): string {
  try {
    return localStorage.getItem(LOGOUT_MARKER_KEY) ?? logoutMarker;
  } catch {
    return logoutMarker;
  }
}

export function markLogout(): void {
  logoutMarker = `${TAB_ID}_${Date.now()}`;
  try {
    localStorage.setItem(LOGOUT_MARKER_KEY, logoutMarker);
  } catch {
    // Ignore storage access errors in restricted browsing modes
  }
}

export function isTokenFresh(token: string | null | undefined, bufferMs = 0): boolean {
  const claims = decodeAuthToken(token);
  if (!claims || !claims.expiresAt) return false;
  return claims.expiresAt - bufferMs > serverNow();
}

export function getStoredAuthToken(): string | null {
  try {
    return sessionStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredAuthToken(token: string | null): void {
  try {
    if (token) {
      sessionStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
    } else {
      sessionStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage access errors in restricted browsing modes
  }
}

export function postAuthSyncMessage(message: AuthSyncMessage): void {
  const channel = getChannel();
  if (!channel) return;
  try {
    channel.postMessage(message);
  } catch {
    // Ignore channel posting errors if channel closed
  }
}

export function subscribeAuthSync(
  handler: (message: AuthSyncMessage) => void
): () => void {
  const channel = getChannel();
  if (!channel) return () => {};

  const onMessage = (event: MessageEvent<AuthSyncMessage>) => {
    const data = event.data;
    if (!data || data.senderId === TAB_ID) return;
    handler(data);
  };

  channel.addEventListener("message", onMessage);
  return () => {
    channel.removeEventListener("message", onMessage);
  };
}

/**
 * Ask sibling tabs with an active Firebase user to force-refresh the ID token
 * and broadcast AUTH_RENEWED back. Resolves with the new token or null on timeout.
 */
export function requestCrossTabTokenRefresh(
  timeoutMs = 2000,
  excludeToken?: string | null
): Promise<string | null> {
  const channel = getChannel();
  if (!channel) return Promise.resolve(null);

  const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  return new Promise((resolve) => {
    let settled = false;
    const isUsable = (candidate: string | null | undefined): candidate is string =>
      Boolean(candidate && candidate !== excludeToken && isTokenFresh(candidate, 10_000));

    const finish = (token: string | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      unsubscribe();
      resolve(token);
    };

    const unsubscribe = subscribeAuthSync((msg) => {
      if (
        (msg.type === "AUTH_RENEWED" || msg.type === "SYNC_RESPONSE") &&
        isUsable(msg.payload.token)
      ) {
        finish(msg.payload.token);
      }
    });

    const timer = window.setTimeout(() => {
      // Fallback: ignore the already-rejected token so we do not retry with the same bad JWT.
      const latest = getStoredAuthToken();
      finish(isUsable(latest) ? latest : null);
    }, timeoutMs);

    postAuthSyncMessage({
      type: "TOKEN_REFRESH_REQUEST",
      senderId: TAB_ID,
      requestId,
    });
  });
}

// ─── Session-expired bridge for API layer -> UserAuthContext ──────────────────

type SessionExpiredListener = () => void;
const expiredListeners = new Set<SessionExpiredListener>();

export function onSessionExpiredSignal(listener: SessionExpiredListener): () => void {
  expiredListeners.add(listener);
  return () => {
    expiredListeners.delete(listener);
  };
}

export function emitSessionExpiredSignal(): void {
  expiredListeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // ignore
    }
  });
}
