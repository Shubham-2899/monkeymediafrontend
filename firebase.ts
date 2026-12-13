import { initializeApp } from "firebase/app";
import { getAuth } from "firebase/auth";
import { getFirestore } from "firebase/firestore";
import { setStoredAuthToken } from "./src/utils/authSync";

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
export const auth = getAuth(app);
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

  const fetchToken = async (): Promise<string | null> => {
    try {
      const idToken = await currentUser.getIdToken(forceRefresh);
      if (idToken) {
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
