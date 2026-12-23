import { useCallback, useEffect, useRef, useState } from 'react';
import { AudioWaveform, Download, Piano, Play, Trash2 } from 'lucide-react';

import {
  deleteVocalTake,
  getVocalTakeBlob,
  listVocalTakeSummaries,
  subscribeVocalTakeSummaries,
  type VocalTakeSummary,
} from '../../services/vocalTakeLibrary';
import { downloadBlob } from '../../utils/export';
import { recordingExtension } from '../../utils/recordingFormat';

export const recordingFileName = (name: string, mimeType: string) => {
  const stem = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  return `${stem || 'recording'}.${recordingExtension(mimeType)}`;
};

const describeTake = (take: VocalTakeSummary) => {
  const seconds = Math.max(0, Math.round(take.durationSeconds));
  const date = new Date(take.createdAt);
  return [
    `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`,
    take.note,
    Number.isNaN(date.getTime())
      ? null
      : date.toLocaleString([], { day: 'numeric', hour: 'numeric', minute: '2-digit', month: 'short' }),
  ].filter(Boolean).join(' · ');
};

interface SavedRecordingsProps {
  disabled?: boolean;
  /** Omitted where the recording is already on its way to being transcribed. */
  onPlayAsInstrument?: (blob: Blob, name: string) => Promise<void> | void;
  onTranscribe: (blob: Blob, name: string) => void;
}

/** Every recording kept on this device, each ready to be used again. */
export const SavedRecordings = ({ disabled = false, onPlayAsInstrument, onTranscribe }: SavedRecordingsProps) => {
  const [takes, setTakes] = useState<VocalTakeSummary[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [playing, setPlaying] = useState<{ id: string; url: string } | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const urlRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const refresh = async () => {
      try {
        const next = await listVocalTakeSummaries();
        if (!cancelled) setTakes(next);
      } catch {
        if (cancelled) return;
        setTakes([]);
        setMessage('This browser is not letting SonicStudio store recordings. A private window can cause that.');
      }
    };
    void refresh();
    const unsubscribe = subscribeVocalTakeSummaries(() => void refresh());
    return () => {
      cancelled = true;
      unsubscribe();
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    };
  }, []);

  const withBlob = useCallback(async (
    take: VocalTakeSummary,
    handle: (blob: Blob) => Promise<void> | void,
  ) => {
    setMessage(null);
    setBusyId(take.id);
    try {
      const blob = await getVocalTakeBlob(take.id);
      if (!blob) throw new Error('That recording is no longer on this device.');
      await handle(blob);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not open that recording.');
    } finally {
      setBusyId(null);
    }
  }, []);

  const remove = async (take: VocalTakeSummary) => {
    setConfirmingId(null);
    setMessage(null);
    try {
      await deleteVocalTake(take.id);
      if (playing?.id === take.id) setPlaying(null);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not delete that recording.');
    }
  };

  if (takes === null) return null;

  const buttonClass = 'control-chip flex min-h-9 items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium';

  return (
    <section aria-label="Saved recordings">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="section-label">Saved recordings</h3>
        <span className="text-[11px] text-[var(--text-tertiary)]">{takes.length > 0 ? 'Kept on this device' : ''}</span>
      </div>
      {message ? <p className="mt-2 text-[12px] leading-5 text-[var(--warning)]" role="status">{message}</p> : null}
      {takes.length === 0 && !message ? (
        <p className="mt-2 text-[12px] leading-5 text-[var(--text-secondary)]">Recordings you keep are listed here, ready to use again.</p>
      ) : null}
      <ul className="mt-2 divide-y divide-[var(--border-soft)]">
        {takes.map((take) => (
          <li className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2.5" key={take.id}>
            <div className="min-w-[150px] flex-1">
              <div className="truncate text-[13px] font-medium text-[var(--text-primary)]">{take.name}</div>
              <div className="mt-0.5 text-[11px] text-[var(--text-tertiary)]">{describeTake(take)}</div>
            </div>
            {confirmingId === take.id ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-[12px] text-[var(--text-secondary)]">Delete for good?</span>
                <button className={`${buttonClass} text-[var(--danger)]`} onClick={() => void remove(take)} type="button">Delete</button>
                <button autoFocus className={buttonClass} onClick={() => setConfirmingId(null)} type="button">Keep</button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  aria-label={`Listen to ${take.name}`}
                  className={buttonClass}
                  disabled={busyId === take.id}
                  onClick={() => void withBlob(take, (blob) => {
                    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
                    urlRef.current = URL.createObjectURL(blob);
                    setPlaying({ id: take.id, url: urlRef.current });
                  })}
                  type="button"
                >
                  <Play className="h-3.5 w-3.5" /> Listen
                </button>
                {onPlayAsInstrument ? (
                  <button
                    aria-label={`Play ${take.name} as an instrument`}
                    className={buttonClass}
                    disabled={disabled || busyId === take.id}
                    onClick={() => void withBlob(take, (blob) => onPlayAsInstrument(blob, take.name))}
                    type="button"
                  >
                    <Piano className="h-3.5 w-3.5" /> Instrument
                  </button>
                ) : null}
                <button
                  aria-label={`Transcribe ${take.name}`}
                  className={buttonClass}
                  disabled={disabled || busyId === take.id}
                  onClick={() => void withBlob(take, (blob) => onTranscribe(blob, take.name))}
                  type="button"
                >
                  <AudioWaveform className="h-3.5 w-3.5" /> Transcribe
                </button>
                <button
                  aria-label={`Download ${take.name}`}
                  className={buttonClass}
                  disabled={busyId === take.id}
                  onClick={() => void withBlob(take, (blob) => downloadBlob(blob, recordingFileName(take.name, blob.type)))}
                  title="Download"
                  type="button"
                >
                  <Download className="h-3.5 w-3.5" />
                </button>
                <button
                  aria-label={`Delete ${take.name}`}
                  className={buttonClass}
                  disabled={busyId === take.id}
                  onClick={() => setConfirmingId(take.id)}
                  title="Delete"
                  type="button"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
            {playing?.id === take.id ? <audio autoPlay className="h-9 w-full" controls src={playing.url} /> : null}
          </li>
        ))}
      </ul>
    </section>
  );
};
