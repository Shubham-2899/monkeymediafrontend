import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  onIdTokenChanged,
  signOut,
  GoogleAuthProvider,
  signInWithPopup,
  User,
  setPersistence,
  sendPasswordResetEmail,
  browserLocalPersistence,
} from "firebase/auth";
import { auth, getIdToken } from "../../firebase";
import { AuthContextModel, AuthProviderProps } from "../Interfaces/index";
import {
  AuthSessionPayload,
  decodeAuthToken,
  getStoredAuthToken,
  isTokenFresh,
  onSessionExpiredSignal,
  postAuthSyncMessage,
  setStoredAuthToken,
  subscribeAuthSync,
  TAB_ID,
} from "../utils/authSync";

const userAuthContext = createContext<AuthContextModel>({} as AuthContextModel);

const PROACTIVE_REFRESH_LEAD_MS = 5 * 60 * 1000; // 5 minutes before 1h expiry
const MAX_TIMEOUT_MS = 2_147_483_647;

function buildFallbackUser(payload: {
  uid: string;
  email: string | null;
  displayName: string | null;
}): User {
  return {
    uid: payload.uid,
    email: payload.email,
    displayName: payload.displayName,
  } as User;
}

export function useAuth(): AuthContextModel {
  return useContext(userAuthContext);
}

export function UserAuthContextProvider({ children }: AuthProviderProps) {
  const [user, setUser] = useState<User | null>(null);
  const [login, setLogin] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [loading, setLoading] = useState(true);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [renewedCrossTabAt, setRenewedCrossTabAt] = useState(0);

  const currentUidRef = useRef<string | null>(null);
  const lastBroadcastTokenRef = useRef<string | null>(null);
  const isExplicitLogoutRef = useRef(false);
  const refreshTimerRef = useRef<number | null>(null);
  const userInfoRef = useRef<{ email: string | null; displayName: string | null }>({
    email: null,
    displayName: null,
  });

  const clearRefreshTimer = useCallback(() => {
    if (refreshTimerRef.current !== null) {
      window.clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
    }
  }, []);

  const broadcastSession = useCallback(
    (
      type: "AUTH_RENEWED" | "SYNC_RESPONSE",
      payload: AuthSessionPayload,
      requestId?: string
    ) => {
      if (type === "AUTH_RENEWED" && lastBroadcastTokenRef.current === payload.token && !requestId) {
        return;
      }
      lastBroadcastTokenRef.current = payload.token;
      postAuthSyncMessage(
        type === "AUTH_RENEWED"
          ? { type, senderId: TAB_ID, requestId, payload }
          : { type, senderId: TAB_ID, payload }
      );
    },
    []
  );

  const scheduleProactiveRefresh = useCallback(
    (expiresAt: number) => {
      clearRefreshTimer();
      if (!expiresAt || !auth.currentUser) return;

      const delayMs = Math.min(
        MAX_TIMEOUT_MS,
        Math.max(10_000, expiresAt - Date.now() - PROACTIVE_REFRESH_LEAD_MS)
      );

      refreshTimerRef.current = window.setTimeout(async () => {
        if (!auth.currentUser) return;
        const freshToken = await getIdToken(true);
        if (freshToken) {
          const claims = decodeAuthToken(freshToken);
          const payload: AuthSessionPayload = {
            token: freshToken,
            uid: auth.currentUser.uid,
            email: auth.currentUser.email,
            displayName: auth.currentUser.displayName,
            isAdmin: Boolean(claims?.isAdmin),
            expiresAt: claims?.expiresAt ?? Date.now() + 3600_000,
            issuedAt: Date.now(),
          };
          broadcastSession("AUTH_RENEWED", payload);
          scheduleProactiveRefresh(payload.expiresAt);
        }
      }, delayMs);
    },
    [broadcastSession, clearRefreshTimer]
  );

  const applySessionPayload = useCallback(
    (payload: AuthSessionPayload, fromCrossTab: boolean) => {
      if (!isTokenFresh(payload.token, 5_000)) return;

      const previousUid = currentUidRef.current;
      const isDifferentUser = Boolean(previousUid && previousUid !== payload.uid);

      // Only tokens received from another tab count as already broadcast; marking local ones
      // here would make broadcastSession skip announcing this tab's own login or refresh.
      if (fromCrossTab) {
        lastBroadcastTokenRef.current = payload.token;
      }
      setStoredAuthToken(payload.token);
      currentUidRef.current = payload.uid;
      userInfoRef.current = {
        email: payload.email,
        displayName: payload.displayName,
      };

      setIsAdmin(payload.isAdmin);
      setLogin(true);
      setSessionExpired(false);
      setLoading(false);

      if (auth.currentUser && auth.currentUser.uid === payload.uid) {
        setUser(auth.currentUser);
        scheduleProactiveRefresh(payload.expiresAt);
      } else {
        setUser((prev) => {
          if (!isDifferentUser && prev && prev.uid === payload.uid) {
            return prev;
          }
          return buildFallbackUser(payload);
        });
      }

      if (fromCrossTab) {
        setRenewedCrossTabAt(Date.now());
      }
    },
    [scheduleProactiveRefresh]
  );

  async function logIn(email: string, password: string) {
    isExplicitLogoutRef.current = false;
    // Use local persistence so Firebase shares auth.currentUser across tabs and reloads,
    // allowing silent token refresh even if the original login tab is closed.
    // BroadcastChannel still handles instant cross-tab logout and banner dismissal.
    await setPersistence(auth, browserLocalPersistence);
    const res = await signInWithEmailAndPassword(auth, email, password);
    const token = await res.user.getIdToken();
    if (token) {
      const claims = decodeAuthToken(token);
      const payload: AuthSessionPayload = {
        token,
        uid: res.user.uid,
        email: res.user.email,
        displayName: res.user.displayName,
        isAdmin: Boolean(claims?.isAdmin),
        expiresAt: claims?.expiresAt ?? Date.now() + 3600_000,
        issuedAt: Date.now(),
      };
      applySessionPayload(payload, false);
      broadcastSession("AUTH_RENEWED", payload);
    }
    return res;
  }

  function signUp(email: string, password: string, username: string) {
    console.log("username:", username);
    setLogin(false);
    return createUserWithEmailAndPassword(auth, email, password);
  }

  async function logOut() {
    const uid = currentUidRef.current;
    isExplicitLogoutRef.current = true;
    clearRefreshTimer();
    setStoredAuthToken(null);
    lastBroadcastTokenRef.current = null;
    currentUidRef.current = null;
    userInfoRef.current = { email: null, displayName: null };
    setUser(null);
    setLogin(false);
    setIsAdmin(false);
    setSessionExpired(false);

    postAuthSyncMessage({
      type: "AUTH_LOGOUT",
      senderId: TAB_ID,
      payload: { uid },
    });

    await signOut(auth);
  }

  function resetPassword(email: string) {
    return sendPasswordResetEmail(auth, email);
  }

  async function googleSignIn() {
    isExplicitLogoutRef.current = false;
    // Match email/password persistence so auth.currentUser stays available in sibling tabs.
    await setPersistence(auth, browserLocalPersistence);
    const googleAuthProvider = new GoogleAuthProvider();
    return signInWithPopup(auth, googleAuthProvider);
  }

  useEffect(() => {
    let initialSyncTimer: number | null = null;
    let didReceiveSync = false;

    const unsubscribeSync = subscribeAuthSync(async (msg) => {
      if (msg.type === "AUTH_RENEWED" || msg.type === "SYNC_RESPONSE") {
        didReceiveSync = true;
        applySessionPayload(msg.payload, msg.type === "AUTH_RENEWED");
        return;
      }

      if (msg.type === "SYNC_REQUEST") {
        const storedToken = getStoredAuthToken();
        const uid = currentUidRef.current;
        if (uid && storedToken && isTokenFresh(storedToken, 10_000)) {
          const claims = decodeAuthToken(storedToken);
          broadcastSession("SYNC_RESPONSE", {
            token: storedToken,
            uid,
            email: auth.currentUser?.email ?? userInfoRef.current.email,
            displayName: auth.currentUser?.displayName ?? userInfoRef.current.displayName,
            isAdmin: Boolean(claims?.isAdmin),
            expiresAt: claims?.expiresAt ?? Date.now() + 3600_000,
            issuedAt: Date.now(),
          });
        }
        return;
      }

      if (msg.type === "TOKEN_REFRESH_REQUEST") {
        if (auth.currentUser) {
          const freshToken = await getIdToken(true);
          if (freshToken) {
            const claims = decodeAuthToken(freshToken);
            const payload: AuthSessionPayload = {
              token: freshToken,
              uid: auth.currentUser.uid,
              email: auth.currentUser.email,
              displayName: auth.currentUser.displayName,
              isAdmin: Boolean(claims?.isAdmin),
              expiresAt: claims?.expiresAt ?? Date.now() + 3600_000,
              issuedAt: Date.now(),
            };
            applySessionPayload(payload, false);
            broadcastSession("AUTH_RENEWED", payload, msg.requestId);
          }
        }
        return;
      }

      if (msg.type === "AUTH_LOGOUT") {
        isExplicitLogoutRef.current = true;
        clearRefreshTimer();
        setStoredAuthToken(null);
        lastBroadcastTokenRef.current = null;
        currentUidRef.current = null;
        userInfoRef.current = { email: null, displayName: null };
        setUser(null);
        setLogin(false);
        setIsAdmin(false);
        setSessionExpired(false);
        setLoading(false);
        if (auth.currentUser) {
          signOut(auth).catch(() => {});
        }
      }
    });

    const unsubscribeExpired = onSessionExpiredSignal(() => {
      setSessionExpired(true);
    });

    const unsubscribeAuth = onIdTokenChanged(auth, async (currentuser) => {
      if (currentuser) {
        isExplicitLogoutRef.current = false;
        let firebaseToken: string;
        try {
          firebaseToken = await currentuser.getIdToken();
        } catch (error) {
          // Avoid leaving loading=true if a persisted session's refresh token was revoked or fails.
          // Keep the current page mounted via sessionExpired when a user was already active.
          console.error("Error fetching Firebase ID token:", error);
          setStoredAuthToken(null);
          if (currentUidRef.current) {
            setSessionExpired(true);
          } else {
            setUser(null);
            setLogin(false);
            setIsAdmin(false);
          }
          setLoading(false);
          return;
        }
        const firebaseClaims = decodeAuthToken(firebaseToken);

        // Keep a fresher cross-tab token for the same user if another tab renewed more recently
        const storedToken = getStoredAuthToken();
        const storedClaims = decodeAuthToken(storedToken);
        const shouldPreferStored =
          Boolean(
            storedToken &&
              storedClaims &&
              storedClaims.uid === currentuser.uid &&
              isTokenFresh(storedToken, 5_000) &&
              storedClaims.expiresAt > (firebaseClaims?.expiresAt ?? 0)
          );

        const activeToken = shouldPreferStored && storedToken ? storedToken : firebaseToken;
        const activeClaims = shouldPreferStored ? storedClaims : firebaseClaims;

        const payload: AuthSessionPayload = {
          token: activeToken,
          uid: currentuser.uid,
          email: currentuser.email,
          displayName: currentuser.displayName,
          isAdmin: Boolean(activeClaims?.isAdmin),
          expiresAt: activeClaims?.expiresAt ?? Date.now() + 3600_000,
          issuedAt: Date.now(),
        };

        applySessionPayload(payload, false);
        if (!shouldPreferStored) {
          broadcastSession("AUTH_RENEWED", payload);
        }
        return;
      }

      // Firebase has no local currentUser in this tab
      if (isExplicitLogoutRef.current) {
        setUser(null);
        setLogin(false);
        setIsAdmin(false);
        setLoading(false);
        return;
      }

      const storedToken = getStoredAuthToken();
      if (storedToken && isTokenFresh(storedToken, 5_000)) {
        const claims = decodeAuthToken(storedToken);
        if (claims?.uid) {
          applySessionPayload(
            {
              token: storedToken,
              uid: claims.uid,
              email: claims.email,
              displayName: claims.email,
              isAdmin: claims.isAdmin,
              expiresAt: claims.expiresAt,
              issuedAt: Date.now(),
            },
            false
          );
          return;
        }
      }

      // Ask open sibling tabs for an active session before concluding logged out
      postAuthSyncMessage({ type: "SYNC_REQUEST", senderId: TAB_ID });
      initialSyncTimer = window.setTimeout(() => {
        if (!didReceiveSync) {
          setLoading(false);
        }
      }, 180);
    });

    return () => {
      if (initialSyncTimer !== null) window.clearTimeout(initialSyncTimer);
      clearRefreshTimer();
      unsubscribeAuth();
      unsubscribeExpired();
      unsubscribeSync();
    };
  }, [applySessionPayload, broadcastSession, clearRefreshTimer]);

  const values: AuthContextModel = {
    user,
    logIn,
    signUp,
    logOut,
    googleSignIn,
    login,
    setLogin,
    isAdmin,
    loading,
    sessionExpired,
    renewedCrossTabAt,
    resetPassword,
  };

  return (
    <userAuthContext.Provider value={values}>
      {children}
    </userAuthContext.Provider>
  );
}

export function useUserAuth() {
  return useContext(userAuthContext);
}
