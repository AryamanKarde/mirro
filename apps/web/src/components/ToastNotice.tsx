import { memo } from "react";
import { CloseIcon } from "./Icons.js";

export type ToastTone = "info" | "success" | "warning" | "error";

export interface ToastAction {
  readonly label: string;
  readonly onAction: () => void;
}

export interface ToastMessage {
  readonly id: number;
  readonly tone: ToastTone;
  readonly text: string;
  readonly action?: ToastAction;
}

export interface ToastNoticeProps {
  toast: ToastMessage | null;
  onDismiss: () => void;
}

/**
 * Lightweight, non-blocking status toast for export/import feedback and local
 * persistence warnings or errors.
 */
function ToastNoticeComponent({ toast, onDismiss }: ToastNoticeProps) {
  if (!toast) {
    return null;
  }

  const isUrgent = toast.tone === "error" || toast.tone === "warning";

  return (
    <div
      className={`toast-notice is-${toast.tone}`}
      role={isUrgent ? "alert" : "status"}
      aria-live={isUrgent ? "assertive" : "polite"}
    >
      <span className="toast-notice-text">{toast.text}</span>
      {toast.action && (
        <button
          type="button"
          className="toast-notice-action"
          onClick={() => {
            const run = toast.action?.onAction;
            onDismiss();
            run?.();
          }}
        >
          {toast.action.label}
        </button>
      )}
      <button
        type="button"
        className="toast-notice-close"
        aria-label="Dismiss notification"
        onClick={onDismiss}
      >
        <CloseIcon />
      </button>
    </div>
  );
}

export const ToastNotice = memo(ToastNoticeComponent);
