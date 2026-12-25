import { initializeApp } from "firebase/app";
import {
  browserLocalPersistence,
  browserPopupRedirectResolver,
  initializeAuth,
} from "firebase/auth";
import { getFirestore } from "firebase/firestore";
import { getLogoutMarker, recordClockSkew, setStoredAuthToken } from "./src/utils/authSync";

const apiKey = import.meta.env.VITE_APP_FIREBASE_API_KEY?.trim();
if (!apiKey) {
  throw new Error(
    "Missing Firebase API key. Set VITE_APP_FIREBASE_API_KEY in your Vite environment using your Firebase web app configuration."
  );
}

const firebaseConfig = {
  apiKey,
  authDomain: import.meta.env.VITE_APP_AUTHDOMAIN,
  projectId: import.meta.env.VITE_APP_PROJECTID,
  storageBucket: import.meta.env.VITE_APP_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_APP_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_APP_APPID,
};

// Initialize Firebase
const app = initializeApp(firebaseConfig);
// Pin every tab to localStorage. getAuth() prefers IndexedDB and migrates the session there
// when a new tab loads, which signs the already-open tabs out of Firebase.
export const auth = initializeAuth(app, {
  persistence: browserLocalPersistence,
  popupRedirectResolver: browserPopupRedirectResolver,
});
export const db = getFirestore(app);

let inFlightRefresh: Promise<string | null> | null = null;

export const getIdToken = async (forceRefresh = false): Promise<string | null> => {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    return null;
  }

  if (forceRefresh && inFlightRefresh) {
    return inFlightRefresh;
  }

  const logoutMarker = getLogoutMarker();

  const fetchToken = async (): Promise<string | null> => {
    try {
      const idToken = await currentUser.getIdToken(forceRefresh);
      // The user may have logged out while this was in flight; never store a token after that.
      if (auth.currentUser?.uid !== currentUser.uid || getLogoutMarker() !== logoutMarker) {
        return null;
      }
      if (idToken) {
        if (forceRefresh) recordClockSkew(idToken);
        setStoredAuthToken(idToken);
      }
      return idToken || null;
    } catch (error) {
      console.error("Error getting ID token:", error);
      return null;
    }
  };

  if (!forceRefresh) {
    return fetchToken();
  }

  inFlightRefresh = fetchToken().finally(() => {
    inFlightRefresh = null;
  });
  return inFlightRefresh;
};

export default app;
