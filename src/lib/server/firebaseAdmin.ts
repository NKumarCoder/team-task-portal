import admin from 'firebase-admin';

let adminApp: admin.app.App | null = null;

/**
 * Initializes and returns the singleton Firebase Admin App.
 * Supports explicit service account credentials via FIREBASE_SERVICE_ACCOUNT_KEY (JSON or Base64),
 * standard GOOGLE_APPLICATION_CREDENTIALS, or default initialization with projectId.
 * Note: ID token verification works with projectId alone using Google's public x509 certificates.
 */
export function getFirebaseAdminApp(): admin.app.App {
  if (admin.apps.length > 0) {
    return admin.apps[0]!;
  }

  const projectId = 
    process.env.FIREBASE_PROJECT_ID || 
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || 
    'team-task-portal-54206';

  const serviceAccountKey = 
    process.env.FIREBASE_SERVICE_ACCOUNT_KEY || 
    process.env.FIREBASE_ADMIN_SERVICE_ACCOUNT;

  if (serviceAccountKey) {
    try {
      const cert = serviceAccountKey.trim().startsWith('{')
        ? JSON.parse(serviceAccountKey)
        : JSON.parse(Buffer.from(serviceAccountKey, 'base64').toString('utf8'));
      
      adminApp = admin.initializeApp({
        credential: admin.credential.cert(cert),
        projectId: cert.project_id || projectId,
      });
      console.log('[FirebaseAdmin] Initialized with Service Account Key for project:', cert.project_id || projectId);
      return adminApp;
    } catch (err: any) {
      console.error('[FirebaseAdmin] Failed to parse service account key, falling back to projectId initialization:', err?.message || err);
    }
  }

  adminApp = admin.initializeApp({
    projectId,
  });
  console.log('[FirebaseAdmin] Initialized with projectId for public certificate verification:', projectId);
  return adminApp;
}

export interface VerifiedAuthUser {
  authenticated: boolean;
  uid?: string;
  email?: string;
  decodedToken?: admin.auth.DecodedIdToken;
  status: number;
  error?: string;
}

/**
 * Verifies the incoming HTTP Authorization header against Firebase Auth.
 * Expects: Authorization: Bearer <Firebase_ID_Token>
 * Rejects missing, malformed, invalid, expired or revoked tokens with HTTP 401.
 */
export async function verifyFirebaseBearerToken(authHeader: string | null): Promise<VerifiedAuthUser> {
  if (!authHeader) {
    return {
      authenticated: false,
      status: 401,
      error: 'Unauthorized: Missing Authorization header. A valid Firebase Bearer token is required.'
    };
  }

  const parts = authHeader.trim().split(' ');
  if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer' || !parts[1]) {
    return {
      authenticated: false,
      status: 401,
      error: 'Unauthorized: Malformed Authorization header. Expected "Bearer <token>".'
    };
  }

  const token = parts[1];

  try {
    getFirebaseAdminApp();
    const decoded = await admin.auth().verifyIdToken(token, true);

    if (!decoded || !decoded.uid) {
      return {
        authenticated: false,
        status: 401,
        error: 'Unauthorized: Token payload is invalid.'
      };
    }

    return {
      authenticated: true,
      uid: decoded.uid,
      email: (decoded.email || '').toLowerCase().trim(),
      decodedToken: decoded,
      status: 200
    };
  } catch (err: any) {
    console.warn('[FirebaseAdmin] Token verification failed:', err.code || err.message);

    let errorMsg = 'Unauthorized: Invalid token.';
    if (err.code === 'auth/id-token-expired') {
      errorMsg = 'Unauthorized: Firebase ID token has expired. Please refresh your session.';
    } else if (err.code === 'auth/id-token-revoked') {
      errorMsg = 'Unauthorized: Firebase ID token has been revoked.';
    } else if (err.code === 'auth/user-disabled') {
      errorMsg = 'Forbidden: User account has been disabled in Firebase Authentication.';
    }

    return {
      authenticated: false,
      status: 401,
      error: errorMsg
    };
  }
}
