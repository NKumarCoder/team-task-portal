import { Task, TaskClosureDetails, TaskStatus } from '@/types';

const TRIM_ERROR = 'This field is required and cannot be empty or whitespace only.';

export function requiresBugHotfixClosureChecklist(
  task: Pick<Task, 'issueType'>
): boolean {
  const issueType = task.issueType || 'Task';
  return issueType === 'Bug' || issueType === 'Hotfix';
}

export type StatusChangeIntercept =
  | 'none'
  | 'uat-rejection-modal'
  | 'bug-hotfix-closure-modal';

/** Central gate for UI status transitions — every route to Completed should use this. */
export function getStatusChangeIntercept(
  task: Pick<Task, 'issueType'>,
  targetStatus: TaskStatus
): StatusChangeIntercept {
  if (targetStatus === 'uat-rejected') {
    return 'uat-rejection-modal';
  }
  if (targetStatus === 'completed' && requiresBugHotfixClosureChecklist(task)) {
    return 'bug-hotfix-closure-modal';
  }
  return 'none';
}

export function isValidCodePrUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  try {
    const url = new URL(trimmed);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export type TaskClosureFieldErrors = Partial<
  Record<
    | 'rootCauseAnalysis'
    | 'implementedSolution'
    | 'codePrLink'
    | 'unitTestResults'
    | 'workAround',
    string
  >
>;

export function validateTaskClosureDetailsInput(
  input: Partial<TaskClosureDetails> | undefined | null
): { valid: true; details: Omit<TaskClosureDetails, 'completedBy' | 'completedAt'> } | { valid: false; errors: TaskClosureFieldErrors; message: string } {
  const errors: TaskClosureFieldErrors = {};

  const rootCauseAnalysis = (input?.rootCauseAnalysis ?? '').trim();
  const implementedSolution = (input?.implementedSolution ?? '').trim();
  const codePrLink = (input?.codePrLink ?? '').trim();
  const unitTestResults = (input?.unitTestResults ?? '').trim();
  const workAround = (input?.workAround ?? '').trim();

  if (!rootCauseAnalysis) errors.rootCauseAnalysis = TRIM_ERROR;
  if (!implementedSolution) errors.implementedSolution = TRIM_ERROR;
  if (!unitTestResults) errors.unitTestResults = TRIM_ERROR;
  if (!workAround) errors.workAround = TRIM_ERROR;

  if (!codePrLink) {
    errors.codePrLink = TRIM_ERROR;
  } else if (!isValidCodePrUrl(codePrLink)) {
    errors.codePrLink = 'Enter a valid http or https URL for the pull request or code review link.';
  }

  if (Object.keys(errors).length > 0) {
    return {
      valid: false,
      errors,
      message: 'Please complete all required Bug / Hotfix closure fields before marking this issue Completed.',
    };
  }

  return {
    valid: true,
    details: {
      rootCauseAnalysis,
      implementedSolution,
      codePrLink,
      unitTestResults,
      workAround,
    },
  };
}

export function buildTaskClosureDetailsPayload(
  input: Partial<TaskClosureDetails>,
  completedBy: string,
  completedAt?: string
): TaskClosureDetails {
  const validated = validateTaskClosureDetailsInput(input);
  if (!validated.valid) {
    throw new Error(validated.message);
  }
  return {
    ...validated.details,
    completedBy,
    completedAt: completedAt || new Date().toISOString(),
  };
}

export function closureDetailsToFormDefaults(
  existing?: TaskClosureDetails | null
): Omit<TaskClosureDetails, 'completedBy' | 'completedAt'> {
  return {
    rootCauseAnalysis: existing?.rootCauseAnalysis ?? '',
    implementedSolution: existing?.implementedSolution ?? '',
    codePrLink: existing?.codePrLink ?? '',
    unitTestResults: existing?.unitTestResults ?? '',
    workAround: existing?.workAround ?? '',
  };
}

export function isBugHotfixClosureFormComplete(
  values: Omit<TaskClosureDetails, 'completedBy' | 'completedAt'>
): boolean {
  return validateTaskClosureDetailsInput(values).valid;
}

function escapeHtmlForEmail(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatEmailMultilineBlock(text: string): string {
  return escapeHtmlForEmail(text).replace(/\r\n/g, '\n').replace(/\n/g, '<br/>');
}

function formatClosureCompletionTimestamp(completedAt: string): string {
  const parsed = new Date(completedAt);
  if (Number.isNaN(parsed.getTime())) {
    return escapeHtmlForEmail(completedAt);
  }
  return escapeHtmlForEmail(
    new Intl.DateTimeFormat('en-US', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(parsed)
  );
}

/**
 * Renders the Bug/Hotfix closure section for the existing status-update email.
 * Returns empty string when details are missing or incomplete (backward compatible).
 */
export function buildBugHotfixClosureEmailSectionHtml(options: {
  closureDetails: TaskClosureDetails | undefined | null;
  issueType: string;
  assigneeDisplayName: string;
}): string {
  const details = options.closureDetails;
  if (!details) return '';

  const rootCauseAnalysis = (details.rootCauseAnalysis ?? '').trim();
  const implementedSolution = (details.implementedSolution ?? '').trim();
  const codePrLink = (details.codePrLink ?? '').trim();
  const unitTestResults = (details.unitTestResults ?? '').trim();
  const workAround = (details.workAround ?? '').trim();

  if (!rootCauseAnalysis || !implementedSolution || !codePrLink || !unitTestResults || !workAround) {
    return '';
  }

  if (!isValidCodePrUrl(codePrLink)) {
    return '';
  }

  const issueTypeLabel = escapeHtmlForEmail(options.issueType || 'Task');
  const assigneeLabel = escapeHtmlForEmail(options.assigneeDisplayName || '—');
  const completedByRaw = (details.completedBy ?? '').trim();
  const completedByLabel = escapeHtmlForEmail(
    completedByRaw ? completedByRaw.split('@')[0] : '—'
  );
  const completedAtLabel = details.completedAt
    ? formatClosureCompletionTimestamp(details.completedAt)
    : '—';
  const safeHref = escapeHtmlForEmail(codePrLink);

  const fieldBlock = (label: string, bodyHtml: string) => `
    <tr>
      <td style="padding: 0 0 14px 0;">
        <div style="font-size: 10px; font-weight: 700; color: #b45309; text-transform: uppercase; letter-spacing: 0.8px; margin-bottom: 6px;">${label}</div>
        <div style="background-color: #fffbeb; border-left: 3px solid #f59e0b; padding: 10px 14px; border-radius: 0 6px 6px 0; font-size: 13px; color: #334155; line-height: 1.5;">${bodyHtml}</div>
      </td>
    </tr>
  `;

  return `
    <tr>
      <td style="padding: 0 24px 16px 24px;">
        <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="background-color: #fffbeb; border: 1px solid #fde68a; border-radius: 10px; padding: 14px 16px;">
          <tr>
            <td style="padding-bottom: 12px; border-bottom: 1px solid #fde68a;">
              <div style="font-size: 11px; font-weight: 800; color: #b45309; text-transform: uppercase; letter-spacing: 0.9px;">Bug / Hotfix Closure Details</div>
            </td>
          </tr>
          <tr>
            <td style="padding-top: 12px;">
              <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="margin-bottom: 12px;">
                <tr>
                  <td style="padding: 4px 8px 4px 0; width: 50%; vertical-align: top;">
                    <span style="display: block; color: #92400e; font-size: 10px; text-transform: uppercase; font-weight: 700; margin-bottom: 2px;">Task Type</span>
                    <span style="font-weight: 600; color: #0f172a; font-size: 12px;">${issueTypeLabel}</span>
                  </td>
                  <td style="padding: 4px 0 4px 8px; width: 50%; vertical-align: top;">
                    <span style="display: block; color: #92400e; font-size: 10px; text-transform: uppercase; font-weight: 700; margin-bottom: 2px;">Assigned Developer</span>
                    <span style="font-weight: 600; color: #0f172a; font-size: 12px;">${assigneeLabel}</span>
                  </td>
                </tr>
                <tr>
                  <td style="padding: 4px 8px 4px 0; width: 50%; vertical-align: top;">
                    <span style="display: block; color: #92400e; font-size: 10px; text-transform: uppercase; font-weight: 700; margin-bottom: 2px;">Completed By</span>
                    <span style="font-weight: 600; color: #0f172a; font-size: 12px;">${completedByLabel}</span>
                  </td>
                  <td style="padding: 4px 0 4px 8px; width: 50%; vertical-align: top;">
                    <span style="display: block; color: #92400e; font-size: 10px; text-transform: uppercase; font-weight: 700; margin-bottom: 2px;">Completion Date</span>
                    <span style="font-weight: 600; color: #0f172a; font-size: 12px;">${completedAtLabel}</span>
                  </td>
                </tr>
              </table>
              <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%">
                ${fieldBlock('Root Cause Analysis', `<span style="white-space: pre-wrap;">${formatEmailMultilineBlock(rootCauseAnalysis)}</span>`)}
                ${fieldBlock('Implemented Solution', `<span style="white-space: pre-wrap;">${formatEmailMultilineBlock(implementedSolution)}</span>`)}
                ${fieldBlock(
                  'Link to Code (Ticket PR)',
                  `<a href="${safeHref}" target="_blank" rel="noopener noreferrer" style="color: #4f46e5; font-weight: 600; text-decoration: underline; word-break: break-all;">${safeHref}</a>`
                )}
                ${fieldBlock('Unit Test Results', `<span style="white-space: pre-wrap;">${formatEmailMultilineBlock(unitTestResults)}</span>`)}
                ${fieldBlock('Work Around', `<span style="white-space: pre-wrap;">${formatEmailMultilineBlock(workAround)}</span>`)}
              </table>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  `;
}