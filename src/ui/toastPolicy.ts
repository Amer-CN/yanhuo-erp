export type ToastTone = 'success' | 'error' | 'warning';

export interface ToastPolicy {
  autoDismissMs: number | null;
  closeable: boolean;
}

export interface ToastDescriptor {
  tone: ToastTone;
  actionLabel?: string;
}

export function getToastPolicy(tone: ToastTone, hasAction: boolean): ToastPolicy {
  if (hasAction || tone === 'error' || tone === 'warning') {
    return { autoDismissMs: null, closeable: true };
  }
  return {
    autoDismissMs: 2600,
    closeable: false
  };
}

/**
 * A pending undo remains visible for the user. More important warnings and
 * errors can replace it; routine success feedback cannot erase the undo action.
 */
export function shouldSuppressToast(current: ToastDescriptor | null, next: ToastDescriptor): boolean {
  const currentIsUndo = Boolean(current?.actionLabel?.includes('撤销'));
  if (!currentIsUndo) return false;
  if (next.tone !== 'success' || next.actionLabel) return false;
  return true;
}
