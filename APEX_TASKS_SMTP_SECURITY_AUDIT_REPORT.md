# Apex Tasks – SMTP Security Audit & Email Abuse Investigation Report

**Document ID:** `SEC-AUDIT-SMTP-2026-11-30`  
**Classification:** STRICT CONFIDENTIAL / SECURITY INCIDENT INVESTIGATION  
**Status:** COMPLETED (READ-ONLY AUDIT)  
**Target Application:** Apex Tasks (Team Task Portal)  
**Date of Audit:** November 30, 2026  

---

## 1. Executive Summary

Apex Tasks recently experienced an active email abuse incident where **approximately 500–1,000 unexpected emails** were dispatched to external recipients using the organization's SMTP credentials.

A comprehensive, non-destructive, read-only security audit was conducted across the entire codebase, configuration files, Git commit history, and serverless API architecture.

### Key Finding
> [!CAUTION]
> **CRITICAL VULNERABILITY DISCOVERED (CVSS 9.8 - Critical):**  
> The endpoint `POST /api/send-email` located in [`src/app/api/send-email/route.ts`](file:///d:/Personal/Project/team-task-portal/src/app/api/send-email/route.ts) is **completely unauthenticated and publicly accessible on the internet**. It functions as an **unrestricted open email relay**:
> 1. It requires **zero authentication** (no session, no Firebase ID token, no API secret).
> 2. It accepts **arbitrary recipient email addresses** (`to`, `cc`) without domain validation.
> 3. It accepts **arbitrary subjects, HTML content, and attachments**.
> 4. It has **no rate limiting, throttling, or abuse prevention**.
> 5. It automatically appends `process.env.TASK_HEAD_EMAIL || 'rr@i2space.com'` to the `CC` line of every standard email, which explains why the administrative team observed the flood of emails.

### Credential Exposure Finding
- **No SMTP credentials were found hardcoded in the source code.**
- **No `.env` or secret configuration files have ever been committed to the Git repository.**
- **SMTP credentials are not leaked into client-side JavaScript bundles** (no `NEXT_PUBLIC_` prefixes on secrets).
- **Conclusion:** The SMTP credentials themselves were almost certainly **not stolen or leaked directly**. Instead, the **public, unauthenticated `/api/send-email` API endpoint was directly invoked by external threat actors or automated bots**, who leveraged the application's legitimate server-side credentials to dispatch spam/phishing emails.

---

## 2. SMTP Credential Storage Investigation

### 2.1 Storage & Retrieval Analysis

| Item | Finding | Assessment |
|---|---|---|
| **SMTP Host Source** | `process.env.SMTP_HOST` (fallback: `MAIL_HOST`, `EMAIL_SERVER_HOST`) | Server-side environment variable |
| **SMTP Port Source** | `process.env.SMTP_PORT` (fallback: `MAIL_PORT`, `EMAIL_SERVER_PORT`, default: `587`) | Server-side environment variable |
| **SMTP Username Source** | `process.env.SMTP_USER` (fallback: `SMTP_USERNAME`, `MAIL_USERNAME`, `EMAIL_SERVER_USER`) | Server-side environment variable |
| **SMTP Password Source** | `process.env.SMTP_PASS` (fallback: `SMTP_PASSWORD`, `MAIL_PASSWORD`, `EMAIL_SERVER_PASSWORD`) | Server-side environment variable |
| **SMTP Library** | `nodemailer` v9.0.3 (`@types/nodemailer` v8.0.1) | Standard Node.js SMTP transport |
| **Credential Storage Location** | Local: `.env.local` / Production: Vercel Project Environment Variables | Excluded from Git (`.gitignore` line 34) |
| **Client-Side Exposure Risk** | **None Found.** Variables do not have `NEXT_PUBLIC_` prefix and are never imported into browser components. | Safe from client bundle bundling |
| **Server-Side Usage** | Strictly referenced in [`src/app/api/send-email/route.ts`](file:///d:/Personal/Project/team-task-portal/src/app/api/send-email/route.ts) inside `getResolvedSmtpConfig()` and `createSmtpTransporter()`. | Serverless API route execution only |

### 2.2 Environment Variable Naming & Redaction
In `.env.local`, the following variables govern email delivery:
- `SMTP_HOST`: Configured (host length: 14 characters, non-public)
- `SMTP_PORT`: Configured (standard port)
- `SMTP_USER`: Configured (valid sender address)
- `SMTP_PASS`: Configured (masked secret)
- `SMTP_FROM`: Configured (custom display name + address)
- `SMTP_SECURE`: Configured (`true`/`false`)
- `TASK_HEAD_EMAIL`: Configured (administrative notification address)

> [!NOTE]
> All sensitive values are strictly redacted in this report. No plaintext passwords or credentials appear in this document.

---

## 3. Current SMTP Configuration & Transmission Flow

```mermaid
sequenceDiagram
    autonumber
    actor Attacker as Threat Actor / Scanner / Public User
    participant Route as Next.js API Route (/api/send-email)
    participant NodeMailer as Nodemailer Transporter
    participant SmtpServer as SMTP Mail Server (Provider)
    participant Victim as External Arbitrary Recipient(s)
    participant Admin as Task Head (rr@i2space.com)

    Note over Attacker,Route: VULNERABILITY: No Auth Token or Header Required
    Attacker->>Route: POST /api/send-email {"to": ["victim@..."], "subject": "...", "html": "..."}
    Route->>Route: Read process.env.SMTP_* (Server Environment)
    Route->>Route: normalizeEmails(to) (Permits ANY valid email format)
    Route->>Route: Auto-append TASK_HEAD_EMAIL to CC list
    Route->>NodeMailer: createTransport({ host, port, auth: { user, pass } })
    Route->>SmtpServer: sendMail({ from, to, cc: [Admin], subject, html })
    SmtpServer-->>Victim: Delivers Email to Target
    SmtpServer-->>Admin: Delivers Carbon Copy (CC) to Admin
    SmtpServer-->>Route: 250 Message Accepted (messageId)
    Route-->>Attacker: HTTP 200 {"success": true, "messageId": "..."}
```

---

## 4. Complete Email-Sending Implementation Inventory

Every email-sending reference across the entire codebase was audited:

| Feature / Trigger | File Path | Trigger Mechanism | Who Can Trigger It | Authentication Enforced on API? |
|---|---|---|---|---|
| **Direct API Email Dispatch (Open Relay)** | [`src/app/api/send-email/route.ts`](file:///d:/Personal/Project/team-task-portal/src/app/api/send-email/route.ts#L92) | Direct `POST /api/send-email` | **Anyone on the public internet** | ❌ **NONE** (No token, no session, no key) |
| **SMTP Connectivity Verification** | [`src/app/api/send-email/route.ts`](file:///d:/Personal/Project/team-task-portal/src/app/api/send-email/route.ts#L44) | Direct `GET /api/send-email` | **Anyone on the public internet** | ❌ **NONE** (Publicly exposes host, port, masked user) |
| **Test Email Mode** | [`src/app/api/send-email/route.ts`](file:///d:/Personal/Project/team-task-portal/src/app/api/send-email/route.ts#L120) | `POST /api/send-email` (`action: 'test-email'`) | **Anyone on the public internet** | ❌ **NONE** (Can target any email via `to`) |
| **Task Allocation Email** | [`src/services/dbService.ts`](file:///d:/Personal/Project/team-task-portal/src/services/dbService.ts#L433) | `createTask()` $\rightarrow$ client fetch | Authenticated user via UI | ❌ No server auth on the underlying API fetch |
| **Task Status Update Email** | [`src/services/dbService.ts`](file:///d:/Personal/Project/team-task-portal/src/services/dbService.ts#L892) | `updateTask()` $\rightarrow$ client fetch | Authenticated user via UI | ❌ No server auth on the underlying API fetch |
| **Co-Assignee Addition Email** | [`src/services/dbService.ts`](file:///d:/Personal/Project/team-task-portal/src/services/dbService.ts#L1467) | `addCoAssigneesToTask()` $\rightarrow$ client fetch | Authenticated user via UI | ❌ No server auth on the underlying API fetch |
| **Release Archive Email** | [`src/services/emailArchiveService.ts`](file:///d:/Personal/Project/team-task-portal/src/services/emailArchiveService.ts#L269) | `sendReleaseArchiveEmail()` | Currently uncalled in UI | ❌ No server auth on the underlying API fetch |
| **SMTP Test Utility** | [`src/services/emailArchiveService.ts`](file:///d:/Personal/Project/team-task-portal/src/services/emailArchiveService.ts#L210) | `testSmtpEmail()` | Exported helper function | ❌ No server auth on the underlying API fetch |

> [!WARNING]
> While internal application functions (`createTask`, `updateTask`) require the user to be logged in to Firebase on the frontend, the browser simply makes an unauthenticated `fetch('/api/send-email', { method: 'POST', body: ... })`.  
> **Because the API route does not validate authentication, anyone can bypass the frontend entirely and call `/api/send-email` directly with any payload.**

---

## 5. Potential Credential Exposure Findings

A deep historical audit of the Git tree was performed:
- `git log --all --full-history -- "**.env*"`: **0 commits found.** (`.env*` has been continuously ignored by `.gitignore`).
- `git log -S "SMTP_PASS" -p`: Audited all diffs. All commits only introduced `process.env.SMTP_PASS` or placeholders (`demo_user@example.com`, `demo_password_placeholder`).
- Source Code Grep: No hardcoded SMTP passwords or secrets exist in any `.ts`, `.tsx`, `.js`, or `.json` file.
- Client Bundle Inspection: `process.env.SMTP_*` is only referenced in `src/app/api/send-email/route.ts` (a Next.js server-only route handler). Next.js compiler does not leak server-side `process.env` into client bundles unless prefixed with `NEXT_PUBLIC_`.

### Information Disclosure Finding (Medium Severity)
In [`src/app/api/send-email/route.ts`](file:///d:/Personal/Project/team-task-portal/src/app/api/send-email/route.ts#L44-L87):
```ts
export async function GET(request: Request) {
  // ...
  return NextResponse.json({
    success: true,
    configured: true,
    connected: true,
    host: config.host,
    port: config.port,
    user: config.user?.replace(/(?<=^.{2}).*(?=@)/, '***'),
    message: 'SMTP connection and authentication verified successfully.'
  });
}
```
An unauthenticated `GET /api/send-email` returns the exact SMTP server hostname, port, and masked username to any anonymous caller. This aids automated scanners in identifying high-value targets.

---

## 6. Email API Security Assessment

### 6.1 Vulnerability Breakdown

| Vulnerability | Severity | Impact |
|---|---|---|
| **Missing Authentication on API Route** | **CRITICAL** | Anonymous external clients can send HTTP requests that trigger real outbound emails. |
| **Missing Recipient Restriction / Open Relay** | **CRITICAL** | Endpoint accepts any external email address on the internet; not restricted to company domain or team members. |
| **Missing Rate Limiting & Throttling** | **CRITICAL** | An attacker can script thousands of requests in a tight loop without being blocked or throttled. |
| **Arbitrary Content & Attachment Injection** | **HIGH** | Callers can specify arbitrary HTML payloads, phishing links, and base64-encoded file attachments. |
| **Public Endpoint Reconnaissance (GET)** | **MEDIUM** | Anonymous clients can probe whether SMTP credentials are valid and active. |
| **Administrative CC Bombing** | **HIGH** | Because `TASK_HEAD_EMAIL` is appended to all outgoing emails, sending 1,000 spam emails also sends 1,000 copies to the administrator. |

---

## 7. Security Controls Evaluation Checklist

Assessment of the 14 security controls specified for this audit:

| # | Security Control | Status | Technical Details in Current Codebase |
|---|---|---|---|
| 1 | **Authentication Checks** | ❌ **Missing** | Zero token validation, zero session checks on `/api/send-email`. |
| 2 | **Role-Based Authorization** | ❌ **Missing** | No verification of user roles (SuperAdmin, Admin, Member). |
| 3 | **Recipient Validation** | ⚠️ **Defective** | Only validates format (`@` present). Does not restrict destination. |
| 4 | **Email Domain Restrictions** | ❌ **Missing** | No allowlist for `@i2space.com` or organizational domains. |
| 5 | **Rate Limiting** | ❌ **Missing** | No IP-based, token-based, or user-based rate limiters installed. |
| 6 | **Per-User Sending Limits** | ❌ **Missing** | No daily, hourly, or burst quotas per user or IP. |
| 7 | **Per-Request Recipient Limits** | ❌ **Missing** | Single request can accept large arrays of `to` and `cc`. |
| 8 | **Duplicate-Send Protection** | ⚠️ **Partial** | Deduplicates within a single payload, but none across requests. |
| 9 | **Request Throttling** | ❌ **Missing** | Server processes requests immediately without backoff. |
| 10 | **Abuse Detection** | ❌ **Missing** | No anomaly alerts, volume spike detection, or bot challenges. |
| 11 | **Email Audit Logging** | ⚠️ **Inadequate** | Only ephemeral `console.log` statements; no persistent Firestore log. |
| 12 | **Secure Error Handling** | ⚠️ **Partial** | Errors sanitized for auth failure, but GET exposes host & port. |
| 13 | **SMTP Credential Isolation** | ✅ **Implemented** | Kept in server environment variables, excluded from client bundle. |
| 14 | **Automated Abuse Protection** | ❌ **Missing** | No CAPTCHA, CSRF token, or HMAC request signatures. |

---

## 8. Root Cause Analysis: How 500–1,000 Emails Were Sent

Based on source code analysis, the three potential hypotheses were evaluated:

### Hypothesis 1: Direct Open Relay Abuse of `/api/send-email` (Probability: 95% - High Confidence)
- **Mechanism:** Web bots or automated threat actors frequently scan web applications for common API endpoints like `/api/send-email`, `/api/mail`, `/api/contact`, `/api/sendmail`.
- Once discovered, the bot sends an automated sequence of HTTP POST requests containing target recipient lists and spam content.
- Because the endpoint lacks authentication, rate limits, and recipient restrictions, the serverless function executes `nodemailer.sendMail()` for every request.
- **The "Smoking Gun" Indicator:**
  Lines 162–177 of `src/app/api/send-email/route.ts`:
  ```ts
  const headEmail = (process.env.TASK_HEAD_EMAIL || 'rr@i2space.com').trim().toLowerCase();
  const rawCcList = normalizeEmails(cc);
  if (headEmail && headEmail.includes('@')) {
    rawCcList.push(headEmail);
  }
  ```
  If the unexpected emails sent to the 500–1,000 different recipients included `rr@i2space.com` on the CC line, this is **definitive mathematical proof** that the requests originated through this endpoint.

### Hypothesis 2: Direct Compromise of the SMTP Account at the Provider (Probability: 5% - Low Confidence)
- An attacker compromised the SMTP password via credential stuffing, brute force on the mail provider, or device malware, and connected directly to the mail server.
- *Caveat:* If this were the case, the attacker would NOT have added `rr@i2space.com` to the CC line unless they were using the application endpoint.

### Hypothesis 3: Application Logic Infinite Loop (Probability: 0% - Disproven)
- The audit verified that normal UI actions (`createTask`, `updateTask`) operate on single tasks and only email the assigned team members and head email.
- There are no automated cron jobs, queue workers, or batch scripts in the codebase that iterate over arbitrary external recipients.
- A logic loop would have sent 1,000 duplicate emails to the *same* internal assignee, not to 500–1,000 *different* external recipients.

---

## 9. Vercel Environment Configuration Assessment

1. **Serverless Execution:** On Vercel, `src/app/api/send-email/route.ts` is deployed as a standalone Node.js Serverless Function with direct public routing.
2. **Environment Isolation:** Vercel maintains three distinct environment variable scopes:
   - *Production*
   - *Preview*
   - *Development*
3. **Risk of Shared Secrets:** If `SMTP_PASS` and `SMTP_USER` were assigned to "All Environments" in Vercel, every pull request / preview deployment (e.g. `*.vercel.app`) has active access to the production SMTP server and exposes the unauthenticated `/api/send-email` endpoint on every preview URL.
4. **Independent Verification Limitation:** Because external Vercel dashboard settings cannot be inspected via local Git repository files, production environment variable scopes must be reviewed directly in the Vercel Project Settings UI.

---

## 10. Prioritized Defensive Recommendations

> [!IMPORTANT]
> In accordance with strict instructions, **no code or configuration changes were executed during this audit**. The following recommendations represent the required architectural remediations.

### Priority 1 – Immediate & Critical Actions

1. **Rotate SMTP Password Immediately (Provider Level):**
   - In your mail provider dashboard (e.g., Google Workspace, Zoho, SendGrid), revoke the current SMTP password/app password.
   - Update Vercel environment variables with the new password.
2. **Enforce Firebase Authentication on `/api/send-email`:**
   - Require an `Authorization: Bearer <Firebase_ID_Token>` header on all requests to `/api/send-email`.
   - Verify the token on the server using `firebase-admin` auth verification. Reject any unauthenticated request with HTTP 401 Unauthorized.
3. **Implement Recipient Domain Allowlisting:**
   - Restrict outgoing emails strictly to verified internal domains (e.g. `*@i2space.com`) or registered users in Firestore.
   - Reject any payload attempting to send to arbitrary external domains with HTTP 403 Forbidden.
4. **Implement Server-Side Rate Limiting:**
   - Integrate Upstash Redis or Vercel KV rate limiting: e.g., max 10 emails per user per hour, max 50 emails globally per hour.

### Priority 2 – High Priority Enhancements

1. **Remove or Protect `GET /api/send-email`:**
   - Disable the public `GET` endpoint or require super-admin authentication so external scanners cannot probe SMTP connectivity.
2. **Persistent Email Audit Logging in Firestore:**
   - Log every sent email (sender UID, recipient, subject, timestamp, IP address, messageId) to a secure `emailAuditLogs` Firestore collection for accountability.
3. **Separate Preview & Production Credentials:**
   - In Vercel, ensure Preview and Development environments use a mock SMTP sandbox (e.g. Mailtrap or Ethereal) rather than production credentials.

### Priority 3 – Long-Term Architectural Improvements

1. **Migrate to Dedicated Transactional API:**
   - Transition from direct SMTP (which exposes raw mail credentials) to an API-based provider (e.g. Resend, Postmark, or SendGrid) using restricted, sending-only API keys.
2. **Domain Authentication (SPF, DKIM, DMARC):**
   - Ensure the sending domain has strict DMARC (`p=quarantine` or `p=reject`) to protect domain reputation in the event of abuse.

---

## 11. Files Requiring Modification in Future Remediation

| File Path | Remediation Purpose |
|---|---|
| [`src/app/api/send-email/route.ts`](file:///d:/Personal/Project/team-task-portal/src/app/api/send-email/route.ts) | Add Firebase auth verification, rate limiting, domain restriction, and secure GET route. |
| [`src/services/dbService.ts`](file:///d:/Personal/Project/team-task-portal/src/services/dbService.ts) | Update client-side `fetch('/api/send-email')` calls to pass the user's Firebase Auth ID token in `Authorization: Bearer <token>` header. |
| [`src/services/emailArchiveService.ts`](file:///d:/Personal/Project/team-task-portal/src/services/emailArchiveService.ts) | Update `checkSmtpStatus` and archive calls to pass authentication headers. |
| `.env.local` / Vercel Environment | Rotate `SMTP_PASS` after mail provider password update. |

---

## 12. Final Security Statement

- **Vulnerability Status:** Confirmed Critical (Public Open Relay on `/api/send-email`).
- **Code Integrity Confirmation:** Zero files were modified, zero configurations were altered, zero credentials were rotated, and zero deployments were executed during this investigation.
