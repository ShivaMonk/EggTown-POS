import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import { getStorage } from 'firebase/storage';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);

export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const storage = getStorage(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  errorCode?: string | null;
  errorName?: string | null;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const rawCode =
    error && typeof error === 'object' && 'code' in error
      ? (error as { code?: unknown }).code
      : undefined;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    errorCode: typeof rawCode === 'string' ? rawCode : null,
    errorName: error instanceof Error ? error.name : null,
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

/**
 * Converts raw Firebase / Firestore errors into safe, plain-language POS messages.
 * NEVER exposes email addresses, UIDs, providerInfo, or internal Firestore collection paths.
 */
export function formatUserFriendlyError(
  error: unknown,
  fallback = 'Operation could not be completed. Please try again.'
): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  let innerError = raw;
  if (raw.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as { error?: unknown };
      if (typeof parsed.error === 'string' && parsed.error.trim()) {
        innerError = parsed.error;
      }
    } catch {
      // Keep raw string
    }
  }
  const lower = innerError.toLowerCase();

  if (
    lower.includes('permission-denied') ||
    lower.includes('missing or insufficient permissions') ||
    lower.includes('insufficient permissions')
  ) {
    return fallback;
  }

  if (lower.includes('unauthenticated') || lower.includes('session expired')) {
    return 'Your sign-in session expired. Please sign in with Google again.';
  }

  if (
    lower.includes('unavailable') ||
    lower.includes('client is offline') ||
    lower.includes('network')
  ) {
    return 'Network or database connection unavailable. Please check your connection and try again.';
  }

  if (lower.includes('aborted') || lower.includes('failed-precondition')) {
    return 'Another update happened at the same time. Please try again.';
  }

  if (lower.includes('invalid-argument')) {
    return 'Order or table data could not be validated. Please refresh and try again.';
  }

  if (lower.includes('not-found')) {
    return 'The selected order or table record could not be found.';
  }

  // Never pass raw JSON blobs or authInfo/operationType dumps through to the UI
  if (
    raw.trim().startsWith('{') ||
    raw.toLowerCase().includes('"authinfo"') ||
    raw.toLowerCase().includes('"operationtype"') ||
    lower.includes('firebaseerror') ||
    lower.includes('firestore') ||
    raw.includes('@')
  ) {
    return fallback;
  }

  return raw.trim() || fallback;
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

testConnection();
