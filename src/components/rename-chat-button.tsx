import { useCallback, useState } from "react";
import { createPortal } from "react-dom";
import { Pencil } from "lucide-react";
import { DialogSurface } from "./dialog-surface";

export function RenameChatButton({ title, onRename }: { title: string; onRename: (title: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const close = useCallback(() => setDraft(null), []);
  return <>
    <button type="button" aria-label={`Rename "${title}"`} title="Rename chat"
      onClick={() => setDraft(title)}
      className="grid size-7 shrink-0 place-items-center rounded text-[var(--color-text-dim)] opacity-0 hover:bg-white/10 hover:text-white group-hover:opacity-100 group-focus-within:opacity-100">
      <Pencil className="size-3.5" />
    </button>
    {draft !== null && createPortal(
      <DialogSurface onClose={close} ariaLabel="Rename chat" panelClassName="w-80 max-w-[calc(100vw-32px)] rounded-xl border border-[var(--color-border)] bg-[var(--color-panel)] p-4 shadow-xl">
        <form className="space-y-3" onSubmit={(event) => {
          event.preventDefault();
          if (!draft.trim()) return;
          onRename(draft.trim());
          close();
        }}>
          <label className="block text-sm">Chat title
            <input autoFocus onFocus={(event) => event.target.select()} maxLength={80}
              value={draft} onChange={(event) => setDraft(event.target.value)}
              className="mt-2 w-full rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1.5" />
          </label>
          <div className="flex justify-end gap-2 text-sm">
            <button type="button" className="rounded px-3 py-1.5 hover:bg-white/5" onClick={close}>Cancel</button>
            <button type="submit" disabled={!draft.trim()} className="rounded bg-[var(--color-accent)] px-3 py-1.5 text-white disabled:opacity-50">Save</button>
          </div>
        </form>
      </DialogSurface>, document.body)}
  </>;
}
