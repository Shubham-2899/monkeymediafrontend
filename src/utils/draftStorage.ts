import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "../contexts/UserAuthContext";
import { decodeAuthToken, getStoredAuthToken } from "./authSync";

const DRAFT_PREFIX = "raspix_draft_v1";

function resolveUserScope(uid?: string | null): string {
  if (uid) return uid;
  const tokenClaims = decodeAuthToken(getStoredAuthToken());
  return tokenClaims?.uid || "anonymous";
}

function getStorageKey(pageKey: string, uid?: string | null): string {
  return `${DRAFT_PREFIX}:${resolveUserScope(uid)}:${pageKey}`;
}

export function readDraft<T>(pageKey: string, uid?: string | null): T | null {
  try {
    const raw = localStorage.getItem(getStorageKey(pageKey, uid));
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function writeDraft<T>(pageKey: string, value: T, uid?: string | null): void {
  try {
    localStorage.setItem(getStorageKey(pageKey, uid), JSON.stringify(value));
  } catch {
    // Ignore quota or privacy-mode storage errors
  }
}

export function clearDraft(pageKey: string, uid?: string | null): void {
  try {
    localStorage.removeItem(getStorageKey(pageKey, uid));
  } catch {
    // Ignore storage errors
  }
}

/**
 * React state hook backed by user-scoped localStorage so unfinished inputs,
 * selections, filters, and tabs survive session expiry, logout, and reloads.
 */
export function usePersistedState<T>(
  pageKey: string,
  defaultValue: T | (() => T),
  options?: { debounceMs?: number }
): [T, React.Dispatch<React.SetStateAction<T>>, () => void] {
  const { user } = useAuth();
  const uid = user?.uid ?? null;
  const debounceMs = options?.debounceMs ?? 250;

  const defaultValueRef = useRef(defaultValue);
  defaultValueRef.current = defaultValue;

  const getDefault = useCallback(
    (): T =>
      typeof defaultValueRef.current === "function"
        ? (defaultValueRef.current as () => T)()
        : defaultValueRef.current,
    []
  );

  const [state, setState] = useState<T>(() => {
    const saved = readDraft<T>(pageKey, uid);
    return saved !== null ? saved : getDefault();
  });

  const latestRef = useRef<T>(state);
  latestRef.current = state;

  const prevUidRef = useRef<string | null>(uid);
  const skipNextWriteRef = useRef<boolean>(false);
  // Edit not yet written to storage, with the user it belongs to
  const pendingRef = useRef<{ value: T; uid: string | null } | null>(null);

  // Re-hydrate if user UID resolves or changes (e.g., after re-login/account switch)
  useEffect(() => {
    const prevUid = prevUidRef.current;
    if (prevUid === uid) return;
    prevUidRef.current = uid;

    if (!uid) return;

    const saved = readDraft<T>(pageKey, uid);
    if (saved !== null) {
      skipNextWriteRef.current = true;
      setState(saved);
    } else if (prevUid && prevUid !== uid) {
      // Different account signed in with no draft: reset to defaults instead of leaking previous user's data
      skipNextWriteRef.current = true;
      setState(getDefault());
    } else {
      // Carry current draft forward when transitioning from anonymous -> signed-in uid
      writeDraft(pageKey, latestRef.current, uid);
    }
  }, [getDefault, pageKey, uid]);

  // Debounced auto-save to localStorage
  useEffect(() => {
    if (skipNextWriteRef.current) {
      skipNextWriteRef.current = false;
      return;
    }
    pendingRef.current = { value: state, uid };
    const timer = window.setTimeout(() => {
      pendingRef.current = null;
      writeDraft(pageKey, state, uid);
    }, debounceMs);

    return () => {
      window.clearTimeout(timer);
    };
  }, [pageKey, state, uid, debounceMs]);

  // Flush on tab unload/hide, unmount (in-app navigation, logout redirect) and account
  // change, so the last keystroke is never lost
  useEffect(() => {
    const flush = () => {
      const pending = pendingRef.current;
      if (!pending) return;
      pendingRef.current = null;
      writeDraft(pageKey, pending.value, pending.uid);
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [pageKey, uid]);

  const resetPersistedState = useCallback(() => {
    const fresh = getDefault();
    skipNextWriteRef.current = true;
    pendingRef.current = null;
    clearDraft(pageKey, uid);
    setState(fresh);
  }, [getDefault, pageKey, uid]);

  return [state, setState, resetPersistedState];
}
