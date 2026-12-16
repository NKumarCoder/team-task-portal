import React, { useEffect, useState, useMemo } from 'react';
import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import * as z from 'zod';
import { motion, AnimatePresence } from 'framer-motion';
import { X, Sparkles, Loader2, Check, Copy, AlertTriangle, Bug, CheckSquare, Bookmark, Layers } from 'lucide-react';
import { deleteField } from 'firebase/firestore';
import DatePicker from '@/components/ui/DatePicker';
import MultiAssigneeSelect from '@/components/ui/MultiAssigneeSelect';
import { useAuth } from '@/hooks/useAuth';
import { dbService } from '@/services/dbService';
import { Task, TaskPriority, TaskStatus, Member, Project, Attachment, TaskAssignee, IssueType } from '@/types';
import toast from 'react-hot-toast';
import { TASK_PRIORITIES, ISSUE_TYPES } from '@/constants';
import { formatDate, getTaskAssignees, getTaskAssigneeIds, getTaskAssigneeNames, calculateWorkingDays, calculateEstimatedEffort, formatEstimatedDays, parseDateOnlyToUTC } from '@/utils';

const taskFormSchema = z.object({
  projectName: z.string().min(1, 'Project Name is required'),
  title: z.string().min(1, 'Task Title is required'),
  description: z.string(),
  issueType: z.enum(['Bug', 'Hotfix', 'Task', 'Story', 'Epic']).default('Task'),
  qaOwnerEmail: z.string().optional().default(''),
  parentTaskId: z.string().optional().default(''),
  assigneeEmails: z.array(z.string().email('Invalid email')).min(1, 'At least one assignee is required'),
  priority: z.enum(['critical', 'high', 'medium', 'low']),
  module: z.string().min(1, 'Module is required'),
  startDate: z.string().optional().or(z.literal('')),
  expectedCompletionDate: z.string().optional().or(z.literal('')),
  remarks: z.string().optional().default(''),
}).refine((data) => {
  if (data.startDate && data.expectedCompletionDate) {
    const startUTC = parseDateOnlyToUTC(data.startDate);
    const endUTC = parseDateOnlyToUTC(data.expectedCompletionDate);
    if (startUTC && endUTC && endUTC.getTime() < startUTC.getTime()) {
      return false;
    }
  }
  return true;
}, {
  message: 'Expected completion date cannot be earlier than the start date.',
  path: ['expectedCompletionDate'],
});

type TaskFormValues = z.infer<typeof taskFormSchema>;

interface CreateTaskDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (task: Task) => void;
  taskToEdit?: Task; // If provided, runs Edit mode
  initialTitle?: string; // If provided, pre-populates title (e.g. from To Do conversion)
  initialDueDate?: string; // If provided, pre-populates expected completion date
  initialDescription?: string; // If provided, pre-populates description (e.g. from To Do note)
  initialParentTaskId?: string; // If provided, pre-populates parent task
  initialProjectName?: string; // If provided, pre-populates project name
  initialIssueType?: IssueType; // If provided, pre-populates issue type
}

export default function CreateTaskDialog({
  isOpen,
  onClose,
  onSuccess,
  taskToEdit,
  initialTitle,
  initialDueDate,
  initialDescription,
  initialParentTaskId,
  initialProjectName,
  initialIssueType
}: CreateTaskDialogProps) {
  const { user } = useAuth();
  const [members, setMembers] = useState<Member[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [allTasks, setAllTasks] = useState<Task[]>([]);
  const [loadingMembers, setLoadingMembers] = useState(true);
  const [loadingProjects, setLoadingProjects] = useState(true);
  const [saving, setSaving] = useState(false);
  const [showAddProject, setShowAddProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [addingProject, setAddingProject] = useState(false);
  const [createdTask, setCreatedTask] = useState<Task | null>(null);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [showConfirmClose, setShowConfirmClose] = useState(false);

  const isEditMode = !!taskToEdit;
  const isMemberAndEditing = isEditMode && user?.role === 'Member';

  // React Hook Form
  const {
    register,
    handleSubmit,
    reset,
    watch,
    setValue,
    getValues,
    control,
    formState: { errors, isDirty },
  } = useForm<TaskFormValues>({
    resolver: zodResolver(taskFormSchema) as any,
    defaultValues: {
      projectName: '',
      title: '',
      description: '',
      issueType: 'Task',
      qaOwnerEmail: '',
      parentTaskId: '',
      assigneeEmails: [],
      priority: 'medium',
      module: '',
      startDate: '',
      expectedCompletionDate: '',
      remarks: '',
    }
  });

  const expectedCompletionDate = watch('expectedCompletionDate');
  const startDate = watch('startDate');
  const selectedProjectName = watch('projectName');

  const dateRangeError = useMemo(() => {
    if (startDate && expectedCompletionDate) {
      const startUTC = parseDateOnlyToUTC(startDate);
      const endUTC = parseDateOnlyToUTC(expectedCompletionDate);
      if (startUTC && endUTC && endUTC.getTime() < startUTC.getTime()) {
        return 'Expected completion date cannot be earlier than the start date.';
      }
    }
    return null;
  }, [startDate, expectedCompletionDate]);

  const calculatedDays = useMemo(() => {
    if (!expectedCompletionDate || !startDate || dateRangeError) return 0;
    return calculateWorkingDays(startDate, expectedCompletionDate);
  }, [expectedCompletionDate, startDate, dateRangeError]);

  const calculatedHours = useMemo(() => {
    return calculatedDays * 9;
  }, [calculatedDays]);

  const handleAddProject = async () => {
    if (!newProjectName.trim()) return;
    setAddingProject(true);
    try {
      const created = await dbService.addProject({
        name: newProjectName.trim(),
        createdDate: new Date().toISOString(),
        createdBy: user?.email || 'system@company.com'
      });
      setProjects(prev => [...prev, created]);
      setValue('projectName', created.name);
      setNewProjectName('');
      setShowAddProject(false);
      toast.success('Project added successfully!');
    } catch (err: any) {
      toast.error('Failed to add project');
    } finally {
      setAddingProject(false);
    }
  };

  // Helper to check if candidateId is a descendant of rootId (prevents circular hierarchy)
  const isDescendant = (candidateId: string, rootId: string, tasksList: Task[]): boolean => {
    if (!candidateId || !rootId) return false;
    if (candidateId === rootId) return true;
    const children = tasksList.filter(t => t.parentTaskId === rootId || t.parentTaskId === (tasksList.find(x => x.id === rootId)?.taskId));
    for (const child of children) {
      const childKey = child.id || child.taskId;
      if (childKey === candidateId || child.taskId === candidateId) return true;
      if (isDescendant(candidateId, childKey, tasksList)) return true;
    }
    return false;
  };

  const eligibleParents = useMemo(() => {
    const currentId = taskToEdit?.id || '';
    const currentTaskId = taskToEdit?.taskId || '';
    return allTasks.filter(t => {
      // Cannot be self
      if (taskToEdit && (t.id === currentId || t.taskId === currentTaskId)) return false;
      // Cannot be descendant (prevents circular)
      if (taskToEdit && isDescendant(t.id || t.taskId, currentId || currentTaskId, allTasks)) return false;
      // Filter by project if selected
      if (selectedProjectName && t.projectName !== selectedProjectName) return false;
      return true;
    });
  }, [allTasks, taskToEdit, selectedProjectName]);

  // Load team members, projects & tasks
  useEffect(() => {
    async function loadData() {
      try {
        const [fetchedMembers, fetchedProjects, fetchedTasks] = await Promise.all([
          dbService.getMembers(),
          dbService.getProjects(),
          dbService.getTasks(),
        ]);
        setMembers(fetchedMembers);
        setProjects(fetchedProjects);
        setAllTasks(fetchedTasks);
      } catch (error) {
        console.error('Failed to load dropdown data:', error);
      } finally {
        setLoadingMembers(false);
        setLoadingProjects(false);
      }
    }
    if (isOpen) {
      loadData();
    }
  }, [isOpen]);

  // Handle Edit Prepopulation
  useEffect(() => {
    setCreatedTask(null);
    if (isOpen && taskToEdit) {
      // Format ISO string to YYYY-MM-DD
      const rawDate = taskToEdit.expectedCompletionDate;
      let formattedDate = '';
      if (rawDate) {
        try {
          formattedDate = new Date(rawDate).toISOString().split('T')[0];
        } catch { }
      }

      // Format start date if available
      let formattedStartDate = '';
      if (taskToEdit.startDate) {
        try {
          formattedStartDate = new Date(taskToEdit.startDate).toISOString().split('T')[0];
        } catch { }
      }

      reset({
        projectName: taskToEdit.projectName,
        title: taskToEdit.title,
        description: taskToEdit.description || '',
        issueType: taskToEdit.issueType || 'Task',
        qaOwnerEmail: taskToEdit.qaOwner?.id || taskToEdit.qaOwnerId || '',
        parentTaskId: taskToEdit.parentTaskId || '',
        assigneeEmails: getTaskAssigneeIds(taskToEdit),
        priority: taskToEdit.priority,
        module: taskToEdit.module,
        startDate: formattedStartDate,
        expectedCompletionDate: formattedDate,
        remarks: taskToEdit.remarks || '',
      });
    } else if (isOpen && !taskToEdit) {
      setSelectedFiles([]);
      reset({
        projectName: initialProjectName || '',
        title: initialTitle || '',
        description: initialDescription || '',
        issueType: initialIssueType || 'Task',
        qaOwnerEmail: '',
        parentTaskId: initialParentTaskId || '',
        assigneeEmails: [],
        priority: 'medium',
        module: '',
        startDate: '',
        expectedCompletionDate: initialDueDate ? (initialDueDate.includes('T') ? initialDueDate.split('T')[0] : initialDueDate) : '',
        remarks: '',
      });
    }
  }, [isOpen, taskToEdit, initialTitle, initialDueDate, initialDescription, initialParentTaskId, initialProjectName, initialIssueType, reset]);

  const onSubmit = async (values: TaskFormValues) => {
    setSaving(true);
    try {
      // Resolve all assignees objects
      const assignees: TaskAssignee[] = values.assigneeEmails.map(email => {
        const matched = members.find(m => m.email.toLowerCase() === email.toLowerCase());
        return {
          id: email.toLowerCase(),
          name: matched ? matched.name : email.split('@')[0],
          color: matched?.avatarColor || '#6366f1'
        };
      });
      const assigneeIds = assignees.map(a => a.id);
      const primaryAssignee = assignees[0] || { id: '', name: 'Unassigned', color: '#6366f1' };

      // Resolve QA Owner
      let qaOwnerObj: TaskAssignee | undefined = undefined;
      if (values.qaOwnerEmail) {
        const matchedQa = members.find(m => m.email.toLowerCase() === values.qaOwnerEmail.toLowerCase());
        if (matchedQa) {
          qaOwnerObj = {
            id: matchedQa.email.toLowerCase(),
            name: matchedQa.name,
            color: matchedQa.avatarColor || '#10b981'
          };
        }
      }

      // Resolve Parent Task
      const selectedParent = allTasks.find(t => t.id === values.parentTaskId || t.taskId === values.parentTaskId);
      const parentTaskTitle = selectedParent ? selectedParent.title : undefined;

      if (isEditMode && taskToEdit) {
        // Record timeline history if status changed
        const statusChanged = taskToEdit.status !== 'assigned';
        const currentHistory = taskToEdit.statusHistory || [];
        const newHistory = [...currentHistory];

        if (statusChanged) {
          newHistory.push({
            status: 'assigned' as TaskStatus,
            updatedBy: user?.email || 'system@company.com',
            updatedByName: user?.displayName || 'System User',
            updatedAt: new Date().toISOString(),
            remarks: 'Status transitioned to assigned',
          });
        }

        const hasParent = Boolean(values.parentTaskId && values.parentTaskId.trim());
        const hasQa = Boolean(qaOwnerObj);

        const taskUpdates: any = {
          projectName: values.projectName,
          title: values.title,
          description: values.description,
          issueType: values.issueType,
          assignees,
          assigneeIds,
          // Legacy backward-compatibility fields
          assigneeId: primaryAssignee.id,
          assigneeName: primaryAssignee.name,
          assigneeColor: primaryAssignee.color,
          priority: values.priority,
          status: 'assigned' as TaskStatus,
          module: values.module,
          startDate: values.startDate ? new Date(values.startDate).toISOString() : '',
          expectedCompletionDate: values.expectedCompletionDate ? new Date(values.expectedCompletionDate).toISOString() : '',
          estimatedHours: calculatedHours,
          labels: taskToEdit.labels || [],
          remarks: values.remarks,
          statusHistory: newHistory,
        };

        if (hasParent) {
          taskUpdates.parentTaskId = values.parentTaskId!.trim();
          taskUpdates.parentTaskTitle = parentTaskTitle || '';
        } else {
          taskUpdates.parentTaskId = deleteField();
          taskUpdates.parentTaskTitle = deleteField();
        }

        if (hasQa && qaOwnerObj) {
          taskUpdates.qaOwner = qaOwnerObj;
          taskUpdates.qaOwnerId = qaOwnerObj.id || '';
          taskUpdates.qaOwnerName = qaOwnerObj.name || '';
        } else {
          taskUpdates.qaOwner = deleteField();
          taskUpdates.qaOwnerId = deleteField();
          taskUpdates.qaOwnerName = deleteField();
        }

        await dbService.updateTask(taskToEdit.id!, taskUpdates, user?.email, user?.displayName);
        toast.success('Task updated successfully');
        onSuccess({ ...taskToEdit, ...taskUpdates, updatedDate: new Date().toISOString() });
      } else {
        // Create Mode
        const initialHistory = [
          {
            status: 'assigned' as TaskStatus,
            updatedBy: user?.email || 'system@company.com',
            updatedByName: user?.displayName || 'System User',
            updatedAt: new Date().toISOString(),
            remarks: 'Task created and allocated.'
          }
        ];

        const hasParent = Boolean(values.parentTaskId && values.parentTaskId.trim());
        const hasQa = Boolean(qaOwnerObj);

        const newTask: any = {
          projectName: values.projectName,
          title: values.title,
          description: values.description,
          issueType: values.issueType,
          assignees,
          assigneeIds,
          // Legacy backward-compatibility fields
          assigneeId: primaryAssignee.id,
          assigneeName: primaryAssignee.name,
          assigneeColor: primaryAssignee.color,
          priority: values.priority,
          status: 'assigned' as TaskStatus,
          module: values.module,
          startDate: values.startDate ? new Date(values.startDate).toISOString() : '',
          expectedCompletionDate: values.expectedCompletionDate ? new Date(values.expectedCompletionDate).toISOString() : '',
          estimatedHours: calculatedHours,
          labels: [],
          remarks: values.remarks,
          createdBy: user?.email || 'nm@i2space.com',
          createdByName: user?.displayName || user?.email?.split('@')[0] || 'System User',
          createdDate: new Date().toISOString(),
          updatedDate: new Date().toISOString(),
          statusHistory: initialHistory,
        };

        if (hasParent) {
          newTask.parentTaskId = values.parentTaskId!.trim();
          newTask.parentTaskTitle = parentTaskTitle || '';
        }

        if (hasQa && qaOwnerObj) {
          newTask.qaOwner = qaOwnerObj;
          newTask.qaOwnerId = qaOwnerObj.id || '';
          newTask.qaOwnerName = qaOwnerObj.name || '';
        }

        // Convert selected files to base64 attachments
        const attachmentsData = [];
        for (const file of selectedFiles) {
          try {
            const content = await readAsBase64(file);
            attachmentsData.push({
              name: file.name,
              size: file.size,
              content: content,
              type: file.type
            });
          } catch (err) {
            console.error('Failed to read file:', file.name, err);
          }
        }

        const toastId = toast.loading('Creating task...');
        const created = await dbService.addTask(newTask, user?.email, user?.displayName, attachmentsData);
        toast.success('Task created successfully!', { id: toastId });

        setSelectedFiles([]);
        setSaving(false);
        setCreatedTask(created);
        return;
      }
      onClose();
    } catch (e: any) {
      toast.error(e.message || 'Operation failed');
    } finally {
      setSaving(false);
    }
  };

  const handleClose = () => {
    if (createdTask) {
      onSuccess(createdTask);
      setCreatedTask(null);
    }
    setSelectedFiles([]);
    setShowConfirmClose(false);
    onClose();
  };

  const checkHasUnsavedChanges = () => {
    if (selectedFiles.length > 0) return true;
    if (isDirty) return true;

    // Explicit check against initial values
    const currentVals = getValues();
    if (taskToEdit) {
      const origAssignees = getTaskAssigneeIds(taskToEdit).sort().join(',');
      const currAssignees = (currentVals.assigneeEmails || []).slice().sort().join(',');
      if (currAssignees !== origAssignees) return true;
      if (currentVals.title !== taskToEdit.title) return true;
      if (currentVals.description !== (taskToEdit.description || '')) return true;
      if (currentVals.projectName !== taskToEdit.projectName) return true;
      if (currentVals.module !== taskToEdit.module) return true;
      if (currentVals.priority !== taskToEdit.priority) return true;
      if (currentVals.startDate !== (taskToEdit.startDate ? new Date(taskToEdit.startDate).toISOString().split('T')[0] : '')) return true;
      if (currentVals.expectedCompletionDate !== (taskToEdit.expectedCompletionDate ? new Date(taskToEdit.expectedCompletionDate).toISOString().split('T')[0] : '')) return true;
      if (currentVals.remarks !== (taskToEdit.remarks || '')) return true;
    } else {
      const expectedInitDue = initialDueDate ? (initialDueDate.includes('T') ? initialDueDate.split('T')[0] : initialDueDate) : '';
      if (currentVals.projectName && currentVals.projectName !== '') return true;
      if (currentVals.title && currentVals.title !== (initialTitle || '')) return true;
      if (currentVals.description && currentVals.description !== (initialDescription || '')) return true;
      if (currentVals.module && currentVals.module !== '') return true;
      if (currentVals.assigneeEmails && currentVals.assigneeEmails.length > 0) return true;
      if (currentVals.priority && currentVals.priority !== 'medium') return true;
      if (currentVals.startDate && currentVals.startDate !== '') return true;
      if (currentVals.expectedCompletionDate && currentVals.expectedCompletionDate !== expectedInitDue) return true;
      if (currentVals.remarks && currentVals.remarks !== '') return true;
    }
    return false;
  };

  const requestClose = () => {
    if (createdTask) {
      handleClose();
      return;
    }
    if (checkHasUnsavedChanges()) {
      setShowConfirmClose(true);
    } else {
      handleClose();
    }
  };

  const confirmDiscardAndClose = () => {
    setShowConfirmClose(false);
    reset();
    handleClose();
  };

  const cancelDiscard = () => {
    setShowConfirmClose(false);
  };

  // Close confirmation on Escape key
  useEffect(() => {
    if (!isOpen) {
      setShowConfirmClose(false);
      return;
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (showConfirmClose) {
          setShowConfirmClose(false);
        } else {
          requestClose();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, showConfirmClose, createdTask, isDirty, selectedFiles.length]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const newFiles = Array.from(files);
    setSelectedFiles(prev => [...prev, ...newFiles]);
  };

  const removeSelectedFile = (index: number) => {
    setSelectedFiles(prev => prev.filter((_, i) => i !== index));
  };

  const readAsBase64 = (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.readAsDataURL(file);
      reader.onload = () => {
        const base64 = (reader.result as string).split(',')[1];
        resolve(base64);
      };
      reader.onerror = error => reject(error);
    });
  };



  return (
    <AnimatePresence>
      {isOpen && (
        <div key="create-task-dialog-wrapper" className="fixed inset-0 z-50 flex items-center justify-center p-4">
          {/* Backdrop */}
          <motion.div
            key="create-task-dialog-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 0.5 }}
            exit={{ opacity: 0 }}
            onClick={requestClose}
            className="fixed inset-0 bg-black/60 backdrop-blur-xs"
          />

          {/* Modal Container */}
          <motion.div
            key="create-task-dialog-container"
            initial={{ opacity: 0, scale: 0.95, y: 15 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 15 }}
            className="relative w-full max-w-2xl glass-panel bg-card/95 rounded-2xl p-4 sm:p-5 shadow-2xl border border-card-border overflow-hidden backdrop-blur-lg flex flex-col max-h-[92vh]"
          >
            {createdTask ? (
              <div className="flex flex-col items-center justify-center py-6 text-center space-y-5 flex-1 select-none">
                {/* Success Sparkle Icon */}
                <div className="w-16 h-16 rounded-full bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 flex items-center justify-center animate-bounce shadow-lg shadow-emerald-500/10">
                  <Sparkles className="h-8 w-8 animate-pulse" />
                </div>

                <div className="space-y-1">
                  <h3 className="text-xl font-extrabold tracking-tight text-white">Task Created Successfully!</h3>
                  <p className="text-xs text-muted-foreground">The development task is now saved in the workspace.</p>
                </div>

                {/* monospaced ticket ID card */}
                <div className="w-full max-w-sm glass-panel bg-slate-950/60 p-4 rounded-xl border border-slate-800/80 flex items-center justify-between gap-4">
                  <div className="text-left">
                    <span className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground block mb-0.5">Ticket ID</span>
                    <code className="text-base font-black text-primary font-mono tracking-wide">{createdTask.taskId}</code>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(createdTask.taskId);
                      toast.success('Ticket ID copied to clipboard!');
                    }}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary/10 hover:bg-primary/20 text-xs font-bold text-primary transition-all border border-primary/20 cursor-pointer"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    <span>Copy ID</span>
                  </button>
                </div>

                {/* Task Details Card */}
                <div className="w-full max-w-sm text-left glass-panel bg-card/40 p-4 rounded-xl border border-card-border/60 text-xs space-y-2.5">
                  <div>
                    <span className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground block mb-0.5">Project</span>
                    <span className="font-semibold text-foreground">{createdTask.projectName}</span>
                  </div>
                  <div>
                    <span className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground block mb-0.5">Title</span>
                    <span className="font-semibold text-foreground">{createdTask.title}</span>
                  </div>
                  <div>
                    <span className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground block mb-0.5">Assigned To</span>
                    <span className="font-semibold text-foreground">{getTaskAssigneeNames(createdTask)}</span>
                  </div>
                </div>

                {/* Actions */}
                <div className="flex gap-3 justify-center w-full max-w-sm pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      const shareText = `Ticket: ${createdTask.taskId}\nProject: ${createdTask.projectName}\nTitle: ${createdTask.title}\nAssigned To: ${getTaskAssigneeNames(createdTask)}\nDue Date: ${formatDate(createdTask.expectedCompletionDate)}\nLink: ${window.location.origin}/dashboard`;
                      navigator.clipboard.writeText(shareText);
                      toast.success('Share details copied to clipboard!');
                    }}
                    className="flex-1 py-2 rounded-xl border border-card-border hover:bg-accent/40 text-xs font-bold transition-all cursor-pointer text-muted-foreground hover:text-foreground flex items-center justify-center gap-1.5"
                  >
                    <Copy className="h-4 w-4" />
                    <span>Copy Share Text</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onSuccess(createdTask);
                      setCreatedTask(null);
                      onClose();
                    }}
                    className="flex-1 py-2 rounded-xl bg-primary text-primary-foreground font-semibold hover:bg-primary/95 transition-all text-xs shadow-md shadow-primary/25 cursor-pointer flex items-center justify-center gap-1.5"
                  >
                    Done
                  </button>
                </div>
              </div>
            ) : (
              <>
                {/* Header */}
                <div className="flex justify-between items-center pb-2.5 border-b border-card-border mb-2.5 shrink-0">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center text-primary">
                      <Sparkles className="h-4 w-4" />
                    </div>
                    <h2 className="text-base sm:text-lg font-bold tracking-tight">
                      {isEditMode ? `Edit Task: ${taskToEdit?.taskId}` : 'Create Development Task'}
                    </h2>
                  </div>
                  <button
                    onClick={requestClose}
                    className="p-1 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent/60 cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                {/* Form Wrapper */}
                <form onSubmit={handleSubmit(onSubmit)} className="flex flex-col flex-1 min-h-0 overflow-hidden">
                  {/* Scrollable Form Body */}
                  <div className="space-y-2.5 overflow-y-auto pr-1 flex-1">

                    {/* Issue Type Selector */}
                    <div className="space-y-1">
                      <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Issue Type *</label>
                      <Controller
                        control={control}
                        name="issueType"
                        render={({ field }) => (
                          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2">
                            {ISSUE_TYPES.map(type => {
                              const isSelected = (field.value || 'Task') === type.value;
                              return (
                                <button
                                  key={type.value}
                                  type="button"
                                  onClick={() => field.onChange(type.value)}
                                  disabled={saving || isMemberAndEditing}
                                  className={`flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-lg text-xs font-medium border transition-all ${
                                    isSelected
                                      ? 'bg-primary/10 border-primary text-primary font-semibold shadow-sm'
                                      : 'bg-background/50 border-border text-muted-foreground hover:bg-muted/40 hover:text-foreground'
                                  }`}
                                >
                                  <span style={{ color: type.color }} className="text-xs">●</span>
                                  <span>{type.label}</span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      />
                    </div>

                    {/* Row 1: Project Name & Module */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                      <div className="space-y-1">
                        <div className="flex justify-between items-center">
                          <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Project Name *</label>
                          {user?.role === 'SuperAdmin' && (
                            <button
                              type="button"
                              onClick={() => setShowAddProject(!showAddProject)}
                              className="text-[10px] text-primary hover:underline font-bold focus:outline-none"
                            >
                              {showAddProject ? 'Cancel' : '+ New Project'}
                            </button>
                          )}
                        </div>

                        {showAddProject ? (
                          <div className="flex gap-2 animate-in fade-in zoom-in-95 duration-100">
                            <input
                              type="text"
                              className="flex-1 px-3 py-1 border border-border rounded-lg bg-background/50 text-xs outline-none focus:border-primary"
                              placeholder="Project Name..."
                              value={newProjectName}
                              onChange={e => setNewProjectName(e.target.value)}
                              disabled={addingProject}
                            />
                            <button
                              type="button"
                              onClick={handleAddProject}
                              disabled={addingProject}
                              className="px-3 py-1 bg-primary text-primary-foreground font-semibold rounded-lg text-xs hover:bg-primary/95 transition-all"
                            >
                              {addingProject ? 'Adding...' : 'Add'}
                            </button>
                          </div>
                        ) : (
                          <select
                            disabled={loadingProjects || isMemberAndEditing}
                            className={`w-full px-3 py-1.5 border rounded-lg bg-background/50 text-xs outline-none cursor-pointer focus:border-primary ${errors.projectName ? 'border-destructive' : 'border-border'
                              }`}
                            {...register('projectName')}
                          >
                            <option value="" disabled>Select a project...</option>
                            {projects.map((proj) => (
                              <option key={proj.id} value={proj.name}>
                                {proj.name}
                              </option>
                            ))}
                          </select>
                        )}
                        {errors.projectName && <p className="text-[9px] text-destructive font-semibold">{errors.projectName.message}</p>}
                      </div>

                      <div className="space-y-1">
                        <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Module *</label>
                        <input
                          type="text"
                          disabled={saving || isMemberAndEditing}
                          className={`w-full px-3 py-1.5 border rounded-lg bg-background/50 outline-none text-xs focus:ring-2 focus:ring-primary/25 ${errors.module ? 'border-destructive' : 'border-border focus:border-primary'
                            }`}
                          placeholder="e.g. Auth Flow"
                          {...register('module')}
                        />
                        {errors.module && <p className="text-[9px] text-destructive font-semibold">{errors.module.message}</p>}
                      </div>
                    </div>

                    {/* Row: Parent Task & QA Owner */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                      <div className="space-y-1">
                        <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                          Parent Task <span className="text-[9px] font-normal text-muted-foreground">(Optional)</span>
                        </label>
                        <select
                          disabled={saving || isMemberAndEditing}
                          className="w-full px-3 py-1.5 border border-border rounded-lg bg-background/50 text-xs outline-none cursor-pointer focus:border-primary text-foreground"
                          {...register('parentTaskId')}
                        >
                          <option value="">None (Top-level task)</option>
                          {eligibleParents.map(task => (
                            <option key={task.id || task.taskId} value={task.id || task.taskId}>
                              {task.taskId ? `[${task.taskId}] ` : ''}{task.title} ({task.issueType || 'Task'})
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="space-y-1">
                        <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                          QA Owner <span className="text-[9px] font-normal text-muted-foreground">(Optional)</span>
                        </label>
                        <select
                          disabled={loadingMembers || saving || isMemberAndEditing}
                          className="w-full px-3 py-1.5 border border-border rounded-lg bg-background/50 text-xs outline-none cursor-pointer focus:border-primary text-foreground"
                          {...register('qaOwnerEmail')}
                        >
                          <option value="">Unassigned</option>
                          {members.filter(m => m.isActive !== false).map((member, idx) => (
                            <option key={member.email || member.id || `qa-${idx}`} value={member.email}>
                              {member.name || member.email} ({member.email})
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {/* Row 2: Task Title */}
                    <div className="space-y-1">
                      <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Task Title *</label>
                      <input
                        type="text"
                        disabled={saving || isMemberAndEditing}
                        className={`w-full px-3 py-1.5 border rounded-lg bg-background/50 outline-none text-xs focus:ring-2 focus:ring-primary/25 ${errors.title ? 'border-destructive' : 'border-border focus:border-primary'
                          }`}
                        placeholder="Summarize the core assignment..."
                        {...register('title')}
                      />
                      {errors.title && <p className="text-[9px] text-destructive font-semibold">{errors.title.message}</p>}
                    </div>

                    {/* Row 3: Assigned To & Priority */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                      <div className="space-y-1">
                        <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Assigned To *</label>
                        <Controller
                          control={control}
                          name="assigneeEmails"
                          render={({ field }) => (
                            <MultiAssigneeSelect
                              members={members}
                              selectedEmails={field.value || []}
                              onChange={field.onChange}
                              hasError={!!errors.assigneeEmails}
                              disabled={loadingMembers || isMemberAndEditing}
                              placeholder="Select team members..."
                            />
                          )}
                        />
                        {errors.assigneeEmails && <p className="text-[9px] text-destructive font-semibold">{errors.assigneeEmails.message}</p>}
                      </div>

                      <div className="space-y-1">
                        <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Priority *</label>
                        <select
                          disabled={saving || isMemberAndEditing}
                          className="w-full px-3 py-1.5 border border-border rounded-lg bg-background/50 text-xs outline-none cursor-pointer focus:border-primary"
                          {...register('priority')}
                        >
                          {TASK_PRIORITIES.map(p => (
                            <option key={p.value} value={p.value}>{p.label}</option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {/* Row 4: Start Date & Expected Completion Date */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                      <div className="space-y-1">
                        <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Start Date</label>
                        <Controller
                          control={control}
                          name="startDate"
                          render={({ field }) => (
                            <DatePicker
                              value={field.value}
                              onChange={field.onChange}
                              hasError={!!errors.startDate}
                              placeholder="mm/dd/yyyy"
                              align="left"
                              disabled={saving || isMemberAndEditing}
                            />
                          )}
                        />
                        {errors.startDate && <p className="text-[9px] text-destructive font-semibold">{errors.startDate.message}</p>}
                      </div>

                      <div className="space-y-1">
                        <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Expected Completion Date</label>
                        <Controller
                          control={control}
                          name="expectedCompletionDate"
                          render={({ field }) => (
                            <DatePicker
                              value={field.value}
                              onChange={field.onChange}
                              hasError={!!errors.expectedCompletionDate}
                              placeholder="mm/dd/yyyy"
                              align="right"
                              disabled={saving || isMemberAndEditing}
                            />
                          )}
                        />
                        {(errors.expectedCompletionDate?.message || dateRangeError) && (
                          <p className="text-[9px] text-destructive font-semibold">
                            {errors.expectedCompletionDate?.message || dateRangeError}
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Estimated Effort Display */}
                    {!errors.expectedCompletionDate && !errors.startDate && !dateRangeError && (
                      <div className="flex items-center justify-between px-3 py-1.5 bg-primary/5 border border-primary/15 rounded-lg">
                        <div>
                          <span className="text-[11px] font-semibold text-foreground/90 block">Estimated Effort</span>
                          <span className="text-[9px] text-muted-foreground">Calculated automatically</span>
                        </div>
                        <span className="text-xs font-bold text-primary font-mono bg-primary/10 px-2 py-0.5 rounded-md border border-primary/20">
                          {formatEstimatedDays(calculatedDays)}
                        </span>
                      </div>
                    )}

                    {/* Row 5: Description (Optional) */}
                    <div className="space-y-1">
                      <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Description</label>
                      <textarea
                        rows={2}
                        disabled={isMemberAndEditing}
                        className="w-full px-3 py-1.5 border border-border rounded-lg bg-background/50 outline-none text-xs focus:ring-2 focus:ring-primary/25 resize-y font-medium text-foreground min-h-[52px] disabled:opacity-75 disabled:cursor-not-allowed"
                        placeholder="Explain details, expectations, or requirements..."
                        {...register('description')}
                      />
                    </div>

                    {/* Attachments Section (Only for task creation/email) */}
                    {!isEditMode && (
                      <div className="space-y-1 pt-0.5">
                        <div className="flex items-center justify-between">
                          <div>
                            <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground block">
                              Attachments
                            </span>
                            <span className="text-[10px] text-muted-foreground">
                              Optional · Logs, text files, PDFs, images
                            </span>
                          </div>
                          <label className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-accent/60 hover:bg-accent text-[11px] font-semibold text-primary border border-border/80 transition-colors cursor-pointer select-none">
                            <span>+ Add File(s)</span>
                            <input
                              type="file"
                              multiple
                              className="hidden"
                              onChange={handleFileChange}
                              disabled={saving}
                            />
                          </label>
                        </div>

                        {selectedFiles.length > 0 && (
                          <div className="space-y-1 max-h-[80px] overflow-y-auto bg-slate-950/40 p-2 rounded-lg border border-border mt-1">
                            {selectedFiles.map((file, idx) => {
                              const sizeMB = (file.size / (1024 * 1024)).toFixed(2);
                              return (
                                <div key={idx} className="flex items-center justify-between px-2 py-1 rounded-md bg-background/60 border border-border/50 text-xs">
                                  <span className="truncate flex-1 text-[11px] font-medium pr-2 text-foreground" title={file.name}>
                                    📎 {file.name} <span className="text-[10px] text-muted-foreground">({sizeMB} MB)</span>
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => removeSelectedFile(idx)}
                                    className="text-destructive hover:text-destructive/80 transition-colors cursor-pointer p-0.5"
                                  >
                                    <X className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}

                  </div>

                  {/* Submit panel - Sticky Footer */}
                  <div className="flex gap-2.5 justify-end pt-2.5 border-t border-card-border mt-2 shrink-0">
                    <button
                      type="button"
                      onClick={requestClose}
                      disabled={saving}
                      className="px-4 py-1.5 border border-border hover:bg-accent/40 rounded-lg text-xs font-semibold transition-all cursor-pointer text-muted-foreground"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={saving}
                      className="px-4 py-1.5 bg-primary text-primary-foreground font-semibold hover:bg-primary/95 transition-all rounded-lg text-xs shadow-lg shadow-primary/20 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      {saving ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          Saving...
                        </>
                      ) : (
                        <>
                          <Check className="h-3.5 w-3.5" />
                          {isEditMode ? 'Save Changes' : 'Create Task'}
                        </>
                      )}
                    </button>
                  </div>

                </form>
              </>
            )}
          </motion.div>

          {/* Unsaved Changes Confirmation Dialog */}
          <AnimatePresence>
            {showConfirmClose && (
              <div
                key="unsaved-changes-dialog"
                className="fixed inset-0 z-60 flex items-center justify-center p-4"
                onClick={(e) => e.stopPropagation()}
              >
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 0.6 }}
                  exit={{ opacity: 0 }}
                  onClick={cancelDiscard}
                  className="fixed inset-0 bg-black/70 backdrop-blur-xs"
                />
                <motion.div
                  initial={{ opacity: 0, scale: 0.95, y: 10 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.95, y: 10 }}
                  className="relative w-full max-w-md glass-panel bg-card/98 border border-card-border p-5 rounded-2xl shadow-2xl z-10 select-none"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-start gap-3.5">
                    <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-500 shrink-0">
                      <AlertTriangle className="h-5 w-5" />
                    </div>
                    <div className="space-y-1">
                      <h3 className="text-base font-bold text-foreground">
                        {isEditMode ? 'Close Edit Task?' : 'Close Create Task?'}
                      </h3>
                      <p className="text-xs text-muted-foreground leading-relaxed">
                        Are you sure you want to close this task? Any unsaved changes will be lost.
                      </p>
                    </div>
                  </div>
                  <div className="flex gap-2.5 justify-end pt-4 mt-4 border-t border-card-border">
                    <button
                      type="button"
                      onClick={cancelDiscard}
                      className="px-4 py-2 border border-border hover:bg-accent/50 rounded-xl text-xs font-semibold text-muted-foreground hover:text-foreground transition-all cursor-pointer"
                    >
                      Cancel / Keep Editing
                    </button>
                    <button
                      type="button"
                      onClick={confirmDiscardAndClose}
                      className="px-4 py-2 bg-destructive text-destructive-foreground hover:bg-destructive/90 rounded-xl text-xs font-semibold shadow-md transition-all cursor-pointer"
                    >
                      Close / Discard
                    </button>
                  </div>
                </motion.div>
              </div>
            )}
          </AnimatePresence>
        </div>
      )}
    </AnimatePresence>
  );
}
