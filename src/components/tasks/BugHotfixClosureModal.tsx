'use client';

import React, { useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { X, AlertCircle, CheckCircle2, Loader2, ClipboardCheck, ArrowRight } from 'lucide-react';
import { Task, TaskClosureDetails } from '@/types';
import StatusBadge from './StatusBadge';
import {
  closureDetailsToFormDefaults,
  isBugHotfixClosureFormComplete,
  validateTaskClosureDetailsInput,
  TaskClosureFieldErrors,
} from '@/utils/taskClosure';

interface BugHotfixClosureModalProps {
  isOpen: boolean;
  onClose: () => void;
  task: Task | null;
  onConfirm: (details: Omit<TaskClosureDetails, 'completedBy' | 'completedAt'>) => Promise<void>;
}

type FormState = Omit<TaskClosureDetails, 'completedBy' | 'completedAt'>;

function BugHotfixClosureModalContent({
  task,
  onClose,
  onConfirm,
}: {
  task: Task;
  onClose: () => void;
  onConfirm: BugHotfixClosureModalProps['onConfirm'];
}) {
  const [form, setForm] = useState<FormState>(() => closureDetailsToFormDefaults(task.closureDetails));
  const [fieldErrors, setFieldErrors] = useState<TaskClosureFieldErrors>({});
  const [submitError, setSubmitError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [touched, setTouched] = useState<Partial<Record<keyof FormState, boolean>>>({});

  const canSubmit = useMemo(() => isBugHotfixClosureFormComplete(form), [form]);

  const setField = (key: keyof FormState, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    if (submitError) setSubmitError('');
    if (fieldErrors[key]) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const validation = validateTaskClosureDetailsInput(form);
    if (!validation.valid) {
      setFieldErrors(validation.errors);
      setSubmitError(validation.message);
      return;
    }

    setSubmitError('');
    setFieldErrors({});
    setSubmitting(true);
    try {
      await onConfirm(validation.details);
      onClose();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to complete issue. Please try again.';
      setSubmitError(message);
    } finally {
      setSubmitting(false);
    }
  };

  const renderField = (
    key: keyof FormState,
    label: string,
    options: { multiline?: boolean; placeholder: string; type?: string }
  ) => {
    const showError = touched[key] && fieldErrors[key];
    return (
      <div className="space-y-1.5" key={key}>
        <label className="text-[11px] font-bold text-slate-300 uppercase tracking-wider">
          {label} <span className="text-rose-400">*</span>
        </label>
        {options.multiline ? (
          <textarea
            value={form[key]}
            onChange={(e) => setField(key, e.target.value)}
            onBlur={() => setTouched((t) => ({ ...t, [key]: true }))}
            rows={3}
            placeholder={options.placeholder}
            className={`w-full px-3.5 py-2.5 bg-slate-950/80 border rounded-xl text-xs text-slate-200 placeholder-slate-500 outline-none transition-all resize-none ${
              showError
                ? 'border-rose-500/70 focus:border-rose-500 focus:ring-1 focus:ring-rose-500/30'
                : 'border-slate-700/80 focus:border-primary focus:ring-1 focus:ring-primary/25'
            }`}
          />
        ) : (
          <input
            type={options.type || 'text'}
            value={form[key]}
            onChange={(e) => setField(key, e.target.value)}
            onBlur={() => setTouched((t) => ({ ...t, [key]: true }))}
            placeholder={options.placeholder}
            className={`w-full px-3.5 py-2.5 bg-slate-950/80 border rounded-xl text-xs text-slate-200 placeholder-slate-500 outline-none transition-all ${
              showError
                ? 'border-rose-500/70 focus:border-rose-500 focus:ring-1 focus:ring-rose-500/30'
                : 'border-slate-700/80 focus:border-primary focus:ring-1 focus:ring-primary/25'
            }`}
          />
        )}
        {showError && (
          <p className="text-[11px] text-rose-400 flex items-center gap-1 font-medium">
            <AlertCircle className="h-3 w-3 shrink-0" />
            <span>{fieldErrors[key]}</span>
          </p>
        )}
      </div>
    );
  };

  return (
    <AnimatePresence>
      <div key="bug-hotfix-closure-backdrop" className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
        <motion.div
          key="bug-hotfix-closure-panel"
          initial={{ opacity: 0, scale: 0.95, y: -10 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.95, y: -10 }}
          transition={{ duration: 0.15 }}
          className="w-full max-w-lg bg-slate-900 border border-slate-700/80 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
        >
          <div className="flex items-center justify-between px-5 py-4 border-b bg-amber-950/20 border-amber-900/30">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg flex items-center justify-center font-bold shrink-0 bg-amber-500/20 text-amber-400 border border-amber-500/30">
                <ClipboardCheck className="h-4 w-4" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-white leading-tight">Bug / Hotfix Closure Checklist</h3>
                <p className="text-[10px] text-muted-foreground mt-0.5 font-mono">
                  {task.taskId} · {task.projectName}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0">
            <div className="p-5 space-y-4 overflow-y-auto flex-1">
              <p className="text-xs text-slate-400 leading-relaxed">
                Before closing this issue, please provide the following implementation and testing details.
              </p>

              <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-3 space-y-2">
                <p className="text-xs font-semibold text-white line-clamp-2">{task.title}</p>
                <div className="flex items-center gap-2 pt-1">
                  <StatusBadge status={task.status} />
                  <ArrowRight className="h-3 w-3 text-slate-500 shrink-0" />
                  <StatusBadge status="completed" />
                </div>
              </div>

              {renderField('rootCauseAnalysis', 'Root Cause Analysis', {
                multiline: true,
                placeholder: 'Explain why the issue occurred and the actual root cause...',
              })}
              {renderField('implementedSolution', 'Implemented Solution', {
                multiline: true,
                placeholder: 'Describe what changes were implemented and how the issue was fixed...',
              })}
              {renderField('codePrLink', 'Link to Code (Ticket PR)', {
                type: 'url',
                placeholder: 'https://github.com/org/repo/pull/123',
              })}
              {renderField('unitTestResults', 'Unit Test Results', {
                multiline: true,
                placeholder: 'List test cases executed, results (Passed/Failed), and verification performed...',
              })}
              {renderField('workAround', 'Work Around', {
                multiline: true,
                placeholder: 'Temporary workaround, DB changes, or enter N/A / No workaround required...',
              })}

              {submitError && (
                <p className="text-[11px] text-rose-400 flex items-center gap-1 font-medium">
                  <AlertCircle className="h-3 w-3 shrink-0" />
                  <span>{submitError}</span>
                </p>
              )}
            </div>

            <div className="flex items-center justify-end gap-2.5 px-5 py-4 border-t border-slate-800 bg-slate-900/80">
              <button
                type="button"
                onClick={onClose}
                disabled={submitting}
                className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-300 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || !canSubmit}
                className="px-4 py-2 rounded-xl text-xs font-bold text-white transition-all flex items-center gap-1.5 cursor-pointer shadow-md bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {submitting ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Completing...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>Complete Issue</span>
                  </>
                )}
              </button>
            </div>
          </form>
        </motion.div>
      </div>
    </AnimatePresence>
  );
}

export default function BugHotfixClosureModal({
  isOpen,
  onClose,
  task,
  onConfirm,
}: BugHotfixClosureModalProps) {
  if (!isOpen || !task) return null;

  return (
    <BugHotfixClosureModalContent
      key={task.id}
      task={task}
      onClose={onClose}
      onConfirm={onConfirm}
    />
  );
}