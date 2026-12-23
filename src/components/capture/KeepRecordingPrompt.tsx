import { useEffect, useRef } from 'react';

interface KeepRecordingPromptProps {
  detail?: string;
  isSaving?: boolean;
  onDiscard: () => void;
  /** Left out when there is nothing to keep except by going back. */
  onKeep?: () => void;
  onStay: () => void;
  title?: string;
}

/** Shown in place when a dialog is closed while it holds an unsaved recording. */
export const KeepRecordingPrompt = ({
  detail,
  isSaving = false,
  onDiscard,
  onKeep,
  onStay,
  title = 'Keep this recording?',
}: KeepRecordingPromptProps) => {
  const safeChoiceRef = useRef<HTMLButtonElement>(null);
  useEffect(() => safeChoiceRef.current?.focus(), []);
  const buttonClass = 'control-chip min-h-10 px-4 py-2 text-[12px] font-semibold';

  return (
    <div
      aria-label={title}
      className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-[var(--warning)] bg-[var(--bg-panel-strong)] px-4 py-3 sm:px-5"
      role="alertdialog"
    >
      <div className="text-[13px] text-[var(--text-primary)]">
        {title}
        {detail ? <span className="ml-2 text-[12px] text-[var(--text-secondary)]">{detail}</span> : null}
      </div>
      <div className="flex flex-wrap gap-2">
        <button className={buttonClass} onClick={onStay} ref={onKeep ? undefined : safeChoiceRef} type="button">Go back</button>
        <button className={`${buttonClass} text-[var(--danger)]`} onClick={onDiscard} type="button">Discard</button>
        {onKeep ? (
          <button className={buttonClass} data-active="true" disabled={isSaving} onClick={onKeep} ref={safeChoiceRef} type="button">
            {isSaving ? 'Saving…' : 'Keep'}
          </button>
        ) : null}
      </div>
    </div>
  );
};
