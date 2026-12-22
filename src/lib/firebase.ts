import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const googleAuthProvider = new GoogleAuthProvider();
googleAuthProvider.setCustomParameters({ prompt: 'select_account' });

export const FIREBASE_AUTH_SETTINGS_URL = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/authentication/settings`;

export function isUnauthorizedDomainError(err: unknown): boolean {
  const code = (err as { code?: string })?.code || '';
  const msg = err instanceof Error ? err.message : String(err || '');
  return code === 'auth/unauthorized-domain' || msg.includes('auth/unauthorized-domain');
}

export function getGoogleAuthErrorMessage(err: unknown): string {
  const code = (err as { code?: string })?.code || '';
  const msg = err instanceof Error ? err.message : String(err || '');
  const hostname = typeof window !== 'undefined' ? window.location.hostname : '';

  if (isUnauthorizedDomainError(err)) {
    return hostname
      ? `Domain "${hostname}" is not yet authorized for Google Sign-In. Add it in Firebase Console → Authentication → Settings → Authorized domains, then click Sign in with Google again.`
      : 'This app domain is not yet authorized for Google Sign-In. Add it in Firebase Console → Authentication → Settings → Authorized domains.';
  }
  if (code === 'auth/popup-closed-by-user' || msg.includes('auth/popup-closed-by-user')) {
    return 'Google Sign-In popup was closed before completing sign-in.';
  }
  if (code === 'auth/popup-blocked' || msg.includes('auth/popup-blocked')) {
    return 'Your browser blocked the Google Sign-In popup. Please allow popups for this site and try again.';
  }
  return msg || 'Google Sign-In failed. Please try again.';
}

function clearCachedOriginValidation(): void {
  try {
    const authInternal = auth as unknown as {
      _key?: () => string;
      _popupRedirectResolver?: {
        originValidationPromises?: Record<string, Promise<void> | undefined>;
      };
    };
    const key = authInternal._key?.();
    const cache = authInternal._popupRedirectResolver?.originValidationPromises;
    if (key && cache && key in cache) {
      delete cache[key];
    }
  } catch {
    // Ignore if Firebase SDK internal shape changes
  }
}

export const signInWithGoogle = () => {
  clearCachedOriginValidation();
  return signInWithPopup(auth, googleAuthProvider);
};
export const logOut = () => signOut(auth);

export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user) {
    const err = new Error('User must be signed in.');
    (err as Error & { code?: string }).code = 'auth/not-signed-in';
    throw err;
  }
  const token = await user.getIdToken();
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(input, { ...init, headers });
}

export { app };
