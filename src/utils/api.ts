import axios, { AxiosInstance, AxiosError, AxiosRequestConfig, AxiosResponse } from "axios";
import { getIdToken } from "../../firebase";
import {
  emitSessionExpiredSignal,
  getStoredAuthToken,
  isTokenFresh,
  requestCrossTabTokenRefresh,
  setStoredAuthToken,
} from "./authSync";

interface ApiParams {
  [key: string]: unknown;
}

interface ApiHeaders {
  [key: string]: string;
}

const TOKEN_EXPIRY_BUFFER_MS = 60_000; // proactively refresh 60s before expiry

let inFlightTokenRefresh: Promise<string | null> | null = null;

const createApiInstance = (customBaseUrl?: string): AxiosInstance => {
  return axios.create({
    baseURL: customBaseUrl || import.meta.env.VITE_APP_API_BASE_URL,
    headers: {
      "Content-Type": "application/json",
    },
  });
};

/**
 * Single-flight token refresh shared across all concurrent API calls.
 * Checks if another tab already renewed the token via BroadcastChannel before
 * calling Firebase getIdToken(true) or asking sibling tabs to refresh.
 */
async function refreshTokenSingleFlight(failedToken: string | null): Promise<string | null> {
  const latestStored = getStoredAuthToken();
  if (latestStored && latestStored !== failedToken && isTokenFresh(latestStored, 10_000)) {
    return latestStored;
  }

  if (inFlightTokenRefresh) {
    return inFlightTokenRefresh;
  }

  inFlightTokenRefresh = (async () => {
    const localRefreshed = await getIdToken(true);
    if (localRefreshed && isTokenFresh(localRefreshed, 10_000)) {
      return localRefreshed;
    }

    // Check again in case BroadcastChannel delivered a renewed token during local attempt
    const afterLocal = getStoredAuthToken();
    if (afterLocal && afterLocal !== failedToken && isTokenFresh(afterLocal, 10_000)) {
      return afterLocal;
    }

    // Ask any open sibling tab that holds a live Firebase user to refresh and broadcast
    const crossTabToken = await requestCrossTabTokenRefresh(2000, failedToken);
    if (crossTabToken && isTokenFresh(crossTabToken, 10_000)) {
      setStoredAuthToken(crossTabToken);
      return crossTabToken;
    }

    return null;
  })().finally(() => {
    inFlightTokenRefresh = null;
  });

  return inFlightTokenRefresh;
}

async function resolveRequestToken(): Promise<string | null> {
  const stored = getStoredAuthToken();
  if (stored) {
    if (isTokenFresh(stored, TOKEN_EXPIRY_BUFFER_MS)) {
      return stored;
    }
    const refreshed = await refreshTokenSingleFlight(stored);
    return refreshed ?? stored;
  }

  const firebaseToken = await getIdToken(false);
  return firebaseToken ?? getStoredAuthToken();
}

/**
 * Backends without the 401 guard change answer a missing or invalid token with NestJS's default
 * 403 body. Permission denials there look the same, so callers must check the token as well.
 */
const isLegacyGuardRejection = (error: AxiosError): boolean =>
  error.response?.status === 403 &&
  (error.response.data as { message?: string } | undefined)?.message === "Forbidden resource";

async function executeRequest(
  requestConfig: AxiosRequestConfig,
  customBaseUrl?: string,
  additionalHeaders: ApiHeaders = {},
  hasRetried = false,
  overrideToken?: string
): Promise<AxiosResponse> {
  const api = createApiInstance(customBaseUrl);
  const tokenUsed = overrideToken ?? (await resolveRequestToken());
  const headers: ApiHeaders = {
    ...(tokenUsed ? { Authorization: `Bearer ${tokenUsed}` } : {}),
    ...additionalHeaders,
  };

  try {
    const response = await api.request({
      ...requestConfig,
      headers,
    });
    return response;
  } catch (err) {
    const error = err as AxiosError;
    const status = error.response?.status;

    if (error.response) {
      console.error(`Error with ${requestConfig.url}:`, error.response.data);

      // 401 indicates a missing/expired/invalid token. 403 means an authenticated user lacks
      // permission and fails immediately, unless it is an older backend rejecting a stale token.
      if (status === 401 || (isLegacyGuardRejection(error) && !isTokenFresh(tokenUsed))) {
        if (!hasRetried) {
          const renewedToken = await refreshTokenSingleFlight(tokenUsed);
          if (renewedToken) {
            return executeRequest(
              requestConfig,
              customBaseUrl,
              additionalHeaders,
              true,
              renewedToken
            );
          }
        }
        // Keep page mounted and drafts intact; notify UserAuthContext so cross-tab re-login can resume
        setStoredAuthToken(null);
        emitSessionExpiredSignal();
      }
    } else {
      console.error("Error:", error.message);
    }

    throw error;
  }
}

export const apiGet = async (
  url: string,
  params: ApiParams = {},
  customBaseUrl?: string,
  additionalHeaders: ApiHeaders = {}
): Promise<AxiosResponse> => {
  const response = await executeRequest(
    { method: "GET", url, params },
    customBaseUrl,
    additionalHeaders
  );
  console.log("🚀 ~ response:", response);
  return response;
};

export const apiPost = async (
  url: string,
  data: unknown,
  customBaseUrl?: string,
  additionalHeaders: ApiHeaders = {}
): Promise<AxiosResponse> => {
  return executeRequest(
    { method: "POST", url, data },
    customBaseUrl,
    additionalHeaders
  );
};

export const apiPut = async (
  url: string,
  data: unknown,
  customBaseUrl?: string,
  additionalHeaders: ApiHeaders = {}
): Promise<AxiosResponse> => {
  return executeRequest(
    { method: "PUT", url, data },
    customBaseUrl,
    additionalHeaders
  );
};

export const apiDelete = async (
  url: string,
  customBaseUrl?: string,
  additionalHeaders: ApiHeaders = {}
): Promise<AxiosResponse> => {
  return executeRequest(
    { method: "DELETE", url },
    customBaseUrl,
    additionalHeaders
  );
};

export const apiPatch = async (
  url: string,
  data: unknown,
  customBaseUrl?: string,
  additionalHeaders: ApiHeaders = {}
): Promise<AxiosResponse> => {
  return executeRequest(
    { method: "PATCH", url, data },
    customBaseUrl,
    additionalHeaders
  );
};
