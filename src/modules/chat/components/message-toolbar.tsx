import { useState } from "react";
import {
  Copy,
  GitFork,
  Pencil,
  RefreshCw,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { ConfirmDangerModal } from "@/components/confirm-danger-modal";

type MessageToolbarProps = {
  isUser: boolean;
  isStreaming: boolean;
  isLastAssistant: boolean;
  onEdit?: () => void;
  onRegenerate?: () => void;
  onRetry?: () => void;
  onCopy?: () => void;
  onFork?: () => void;
  onDelete?: () => void;
};

export function ToolbarButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick?: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  if (!onClick) return null;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="grid size-7 place-items-center rounded-md text-[var(--color-text-dim)] transition-colors hover:bg-white/[0.08] hover:text-white disabled:pointer-events-none disabled:opacity-30"
    >
      {children}
    </button>
  );
}

export function MessageToolbar({
  isUser,
  isStreaming,
  isLastAssistant,
  onEdit,
  onRegenerate,
  onRetry,
  onCopy,
  onFork,
  onDelete,
}: MessageToolbarProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);

  return (
    <div
      className={`flex w-fit items-center gap-0.5 rounded-lg opacity-0 transition-opacity group-hover/message:opacity-100 group-focus-within/message:opacity-100 ${
        isUser ? "ml-auto" : "self-start"
      }`}
    >
      {isUser && (
        <ToolbarButton label="Edit" onClick={onEdit} disabled={isStreaming}>
          <Pencil className="size-3.5" />
        </ToolbarButton>
      )}
      {!isUser && (
        <>
          <ToolbarButton
            label="Regenerate"
            onClick={onRegenerate}
            disabled={isStreaming || !isLastAssistant}
          >
            <RefreshCw className="size-3.5" />
          </ToolbarButton>
          <ToolbarButton
            label="Retry"
            onClick={onRetry}
            disabled={isStreaming || !isLastAssistant}
          >
            <RotateCcw className="size-3.5" />
          </ToolbarButton>
        </>
      )}
      <ToolbarButton label="Copy" onClick={onCopy} disabled={isStreaming}>
        <Copy className="size-3.5" />
      </ToolbarButton>
      <ToolbarButton label="Fork" onClick={onFork} disabled={isStreaming}>
        <GitFork className="size-3.5" />
      </ToolbarButton>
      <ToolbarButton label="Delete" onClick={onDelete ? () => setConfirmDelete(true) : undefined} disabled={isStreaming}>
        <Trash2 className="size-3.5" />
      </ToolbarButton>
      <ConfirmDangerModal
        open={confirmDelete}
        title="Delete this message?"
        description="This cannot be undone."
        confirmLabel="Delete"
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => {
          onDelete?.();
          setConfirmDelete(false);
        }}
      />
    </div>
  );
}
