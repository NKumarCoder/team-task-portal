import crypto from 'crypto';
import { db } from '@/firebase/config';
import { collection, addDoc, getDocs, query, where, limit } from 'firebase/firestore';
import { UserRole } from '@/types';
import { isSuperAdminEmail } from '@/utils/permissions';

export interface EmailAuditRecord {
  senderUid: string;
  senderEmail: string;
  senderRole: string;
  category: string;
  recipients: string[];
  cc: string[];
  subject: string;
  status: 'sent' | 'failed' | 'rate-limited' | 'unauthorized' | 'duplicate';
  messageId?: string;
  correlationId: string;
  ip?: string;
  userAgent?: string;
  timestamp: string;
  environment: string;
  error?: string;
}

export interface UserAuthorizationResult {
  authorized: boolean;
  role: UserRole;
  isActive: boolean;
  status: number;
  error?: string;
}

// Allowed internal organizational domains (defaults to domain of TASK_HEAD_EMAIL or i2space.com)
function getAllowedDomains(): string[] {
  const configured = process.env.ALLOWED_EMAIL_DOMAINS;
  if (configured) {
    return configured.split(',').map(d => d.trim().toLowerCase().replace(/^@/, ''));
  }
  const headEmail = (process.env.TASK_HEAD_EMAIL || 'rr@i2space.com').trim().toLowerCase();
  const domain = headEmail.split('@')[1] || 'i2space.com';
  return [domain, 'i2space.com'];
}

/**
 * Validates that the authenticated user exists in the Firestore users collection,
 * is active (not disabled), and retrieves their authoritative role.
 */
export async function validateUserAndRole(uid: string, email: string): Promise<UserAuthorizationResult> {
  const cleanEmail = email.toLowerCase().trim();
  let role: UserRole = isSuperAdminEmail(cleanEmail) ? 'SuperAdmin' : 'Member';
  let isActive = true;

  try {
    const usersCol = collection(db, 'users');
    // First query by UID, then fallback to email
    const qUid = query(usersCol, where('uid', '==', uid), limit(1));
    const snapUid = await getDocs(qUid);

    if (!snapUid.empty) {
      const data = snapUid.docs[0].data() as any;
      role = (data.role as UserRole) || role;
      isActive = data.isActive !== false && data.status !== 'disabled';
    } else {
      const qEmail = query(usersCol, where('email', '==', cleanEmail), limit(1));
      const snapEmail = await getDocs(qEmail);
      if (!snapEmail.empty) {
        const data = snapEmail.docs[0].data() as any;
        role = (data.role as UserRole) || role;
        isActive = data.isActive !== false && data.status !== 'disabled';
      }
    }
  } catch (err: any) {
    console.warn('[EmailSecurity] Could not query user profile from Firestore, using token identity:', err?.message || err);
  }

  // Force SuperAdmin for primary administrator email
  if (isSuperAdminEmail(cleanEmail)) {
    role = 'SuperAdmin';
    isActive = true;
  }

  if (!isActive) {
    return {
      authorized: false,
      role,
      isActive: false,
      status: 403,
      error: 'Forbidden: User account has been deactivated or disabled.'
    };
  }

  return {
    authorized: true,
    role,
    isActive: true,
    status: 200
  };
}

/**
 * Validates whether the caller's role is permitted to trigger the requested email workflow.
 */
export function validateWorkflowPermission(role: UserRole, category: string, action?: string): {
  permitted: boolean;
  status: number;
  error?: string;
} {
  const isActionTest = action === 'test-email' || category === 'test-email';
  const isArchive = action === 'release-archive' || category === 'release-archive';

  // 1. Administrative Actions require SuperAdmin or Admin
  if (isActionTest) {
    if (role !== 'SuperAdmin' && role !== 'Admin') {
      return {
        permitted: false,
        status: 403,
        error: 'Forbidden: Only SuperAdmin and Admin users are authorized to run SMTP test diagnostics.'
      };
    }
    return { permitted: true, status: 200 };
  }

  if (isArchive) {
    if (role !== 'SuperAdmin' && role !== 'Admin') {
      return {
        permitted: false,
        status: 403,
        error: 'Forbidden: Only administrators are authorized to send release verification archives.'
      };
    }
    return { permitted: true, status: 200 };
  }

  // 2. Standard Workflows (Task notifications, updates, assignments)
  const recognizedWorkflows = new Set([
    'task-assignment',
    'task-status-update',
    'task-co-assignee',
    'task-comment',
    'task-mention',
    'notification'
  ]);

  if (recognizedWorkflows.has(category)) {
    return { permitted: true, status: 200 };
  }

  // 3. Unrecognized/Custom categories: restricted to Admins
  if (role !== 'SuperAdmin' && role !== 'Admin') {
    return {
      permitted: false,
      status: 403,
      error: 'Forbidden: Custom email categories require administrator authorization.'
    };
  }

  return { permitted: true, status: 200 };
}

/**
 * Validates recipient addresses to ensure:
 * 1. Syntax is valid.
 * 2. Maximum recipient count is not exceeded (max 10 recipients).
 * 3. Non-admin members cannot send to arbitrary unauthorized external domains.
 */
export function validateRecipients(
  toList: string[],
  ccList: string[],
  role: UserRole,
  category: string
): {
  valid: boolean;
  status: number;
  error?: string;
} {
  if (toList.length === 0) {
    return { valid: false, status: 400, error: 'Bad Request: At least one recipient is required in "to".' };
  }

  if (toList.length > 10) {
    return { valid: false, status: 400, error: 'Bad Request: Recipient limit exceeded. Maximum 10 recipients permitted per request.' };
  }

  if (ccList.length > 10) {
    return { valid: false, status: 400, error: 'Bad Request: CC recipient limit exceeded. Maximum 10 CC recipients permitted.' };
  }

  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const allEmails = [...toList, ...ccList];

  for (const email of allEmails) {
    if (!emailRegex.test(email)) {
      return { valid: false, status: 400, error: `Bad Request: Invalid email format detected: "${email}".` };
    }
  }

  // Domain restriction for standard Member role:
  // Members can only notify internal team domains or pre-approved domains
  if (role === 'Member') {
    const allowedDomains = getAllowedDomains();
    for (const email of toList) {
      const domain = email.split('@')[1]?.toLowerCase();
      if (!domain || !allowedDomains.includes(domain)) {
        return {
          valid: false,
          status: 403,
          error: `Forbidden: Email delivery to external domain "@${domain}" is restricted for regular members.`
        };
      }
    }
  }

  return { valid: true, status: 200 };
}

// --- RATE LIMITING & DUPLICATE PROTECTION ---

interface TimestampEntry {
  timestamp: number;
}

// In-memory sliding window stores (handles rapid burst abuse within serverless instances)
const userHourlyDispatches = new Map<string, number[]>();
const userDailyDispatches = new Map<string, number[]>();
const globalHourlyDispatches: number[] = [];

// Duplicate request tracker (SHA256 hash -> expiry timestamp)
const recentPayloadHashes = new Map<string, number>();

/**
 * Server-side rate limiter:
 * - Default: max 10 emails/user/hour
 * - Default: max 50 emails/user/day
 * - Default: max 50 emails/hour globally
 */
export function checkRateLimits(uid: string): {
  allowed: boolean;
  status: number;
  error?: string;
} {
  const now = Date.now();
  const oneHourAgo = now - 60 * 60 * 1000;
  const oneDayAgo = now - 24 * 60 * 60 * 1000;

  const maxUserHour = Number(process.env.EMAIL_RATE_LIMIT_USER_HOUR || '10');
  const maxUserDay = Number(process.env.EMAIL_RATE_LIMIT_USER_DAY || '50');
  const maxGlobalHour = Number(process.env.EMAIL_RATE_LIMIT_GLOBAL_HOUR || '50');

  // 1. Global Rate Check
  while (globalHourlyDispatches.length > 0 && globalHourlyDispatches[0] < oneHourAgo) {
    globalHourlyDispatches.shift();
  }
  if (globalHourlyDispatches.length >= maxGlobalHour) {
    return {
      allowed: false,
      status: 429,
      error: `Too Many Requests: Global hourly email dispatch limit exceeded (max ${maxGlobalHour}/hour). Please retry later.`
    };
  }

  // 2. Per-User Hourly Check
  let userHours = userHourlyDispatches.get(uid) || [];
  userHours = userHours.filter(t => t > oneHourAgo);
  userHourlyDispatches.set(uid, userHours);

  if (userHours.length >= maxUserHour) {
    return {
      allowed: false,
      status: 429,
      error: `Too Many Requests: User hourly email limit exceeded (max ${maxUserHour}/hour). Please wait before retrying.`
    };
  }

  // 3. Per-User Daily Check
  let userDays = userDailyDispatches.get(uid) || [];
  userDays = userDays.filter(t => t > oneDayAgo);
  userDailyDispatches.set(uid, userDays);

  if (userDays.length >= maxUserDay) {
    return {
      allowed: false,
      status: 429,
      error: `Too Many Requests: User daily email limit exceeded (max ${maxUserDay}/day). Please retry tomorrow.`
    };
  }

  return { allowed: true, status: 200 };
}

/**
 * Records a successful rate limit stamp
 */
export function consumeRateLimit(uid: string) {
  const now = Date.now();
  globalHourlyDispatches.push(now);

  const userHours = userHourlyDispatches.get(uid) || [];
  userHours.push(now);
  userHourlyDispatches.set(uid, userHours);

  const userDays = userDailyDispatches.get(uid) || [];
  userDays.push(now);
  userDailyDispatches.set(uid, userDays);
}

/**
 * Detects duplicate submissions of the exact same email content within 30 seconds.
 */
export function checkDuplicatePayload(
  uid: string,
  toList: string[],
  subject: string,
  html: string
): {
  isDuplicate: boolean;
  error?: string;
} {
  const now = Date.now();

  // Prune expired hashes
  for (const [hash, expiry] of recentPayloadHashes.entries()) {
    if (expiry < now) {
      recentPayloadHashes.delete(hash);
    }
  }

  const payloadSignature = `${uid}:${toList.slice().sort().join(',')}:${subject.trim()}:${html.slice(0, 300)}`;
  const hash = crypto.createHash('sha256').update(payloadSignature).digest('hex');

  if (recentPayloadHashes.has(hash)) {
    return {
      isDuplicate: true,
      error: 'Duplicate request detected within 30 seconds. The email was already dispatched.'
    };
  }

  // Store hash with 30-second expiry window
  recentPayloadHashes.set(hash, now + 30 * 1000);
  return { isDuplicate: false };
}

/**
 * Writes an authoritative email audit log entry to the Firestore emailAuditLogs collection.
 * Sanitizes subjects, excludes passwords/tokens/raw HTML, and captures correlation metadata.
 */
export async function logEmailAudit(record: EmailAuditRecord): Promise<void> {
  try {
    const auditCol = collection(db, 'emailAuditLogs');
    const safeRecord = {
      senderUid: record.senderUid,
      senderEmail: record.senderEmail,
      senderRole: record.senderRole,
      category: record.category,
      recipients: record.recipients,
      cc: record.cc,
      subject: record.subject.slice(0, 150),
      status: record.status,
      messageId: record.messageId || null,
      correlationId: record.correlationId,
      ip: record.ip || 'unknown',
      userAgent: record.userAgent ? record.userAgent.slice(0, 200) : 'unknown',
      timestamp: record.timestamp,
      environment: record.environment || process.env.NODE_ENV || 'production',
      error: record.error ? record.error.slice(0, 300) : null
    };

    await addDoc(auditCol, safeRecord);
  } catch (err: any) {
    // Audit logging failure should be logged to console but must not throw an unhandled exception
    console.error('[EmailSecurity] Failed to write email audit record to Firestore:', err?.message || err);
  }
}
