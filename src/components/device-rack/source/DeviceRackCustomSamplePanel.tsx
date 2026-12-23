import { startTransition, type RefObject } from 'react';
import { FolderUp, X } from 'lucide-react';

import { MAX_CUSTOM_SAMPLE_BYTES } from '../../../audio/sampleLibrary';
import type { Track, TrackSource } from '../../../project/schema';
import { detectSampleRootNote } from '../../../services/recordingInstrument';

const ROOT_NOTES = [1, 2, 3, 4, 5, 6].flatMap((octave) => (
  ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'].map((name) => `${name}${octave}`)
));

interface DeviceRackCustomSamplePanelProps {
  fileInputRef: RefObject<HTMLInputElement | null>;
  onSetSampleStatus: (status: string | null) => void;
  onSetTrackSource: (source: Partial<TrackSource>) => void;
  sampleStatus: string | null;
  track: Track;
}

export const DeviceRackCustomSamplePanel = ({
  fileInputRef,
  onSetSampleStatus,
  onSetTrackSource,
  sampleStatus,
  track,
}: DeviceRackCustomSamplePanelProps) => (
  <div className="rounded-[4px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.02)] p-3">
    <div className="section-label">Custom sample</div>
    <div className="mt-2 text-[11px] leading-5 text-[var(--text-secondary)]">
      {track.source.customSampleName
        ? `Loaded: ${track.source.customSampleName}`
        : `Import a short audio file up to ${(MAX_CUSTOM_SAMPLE_BYTES / 1_000_000).toFixed(1)} MB. It will save inside the project.`}
    </div>
    <div className="mt-3 flex flex-wrap gap-2">
      <button
        className="control-chip flex items-center gap-2 px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.14em] hover:text-[var(--text-primary)]"
        data-ui-sound="action"
        onClick={() => fileInputRef.current?.click()}
        type="button"
      >
        <FolderUp className="h-3.5 w-3.5" />
        {track.source.customSampleName ? 'Replace' : 'Import'}
      </button>
      {track.source.customSampleName ? (
        <button
          className="control-chip flex items-center gap-2 px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--danger)]"
          data-ui-sound="danger"
          onClick={() => {
            onSetTrackSource({
              customSampleDataUrl: undefined,
              customSampleName: undefined,
              customSampleRootNote: undefined,
            });
            onSetSampleStatus('Reverted to built-in preset');
          }}
          type="button"
        >
          <X className="h-3.5 w-3.5" />
          Clear custom
        </button>
      ) : null}
    </div>
    {track.source.customSampleName && track.source.samplePlayback !== 'oneshot' ? (
      <label className="mt-3 flex items-center justify-between gap-3 text-[11px] text-[var(--text-secondary)]">
        Pitch of the sample
        <select
          className="control-field h-9 px-2 text-[12px]"
          onChange={(event) => onSetTrackSource({ customSampleRootNote: event.target.value || undefined })}
          title="The note this sample was recorded at. Other notes are tuned from it."
          value={track.source.customSampleRootNote ?? ''}
        >
          <option value="">Not set</option>
          {ROOT_NOTES.map((note) => <option key={note} value={note}>{note}</option>)}
        </select>
      </label>
    ) : null}
    {sampleStatus ? (
      <div className="mt-3 text-[11px] leading-5 text-[var(--text-secondary)]">{sampleStatus}</div>
    ) : null}
    <input
      accept="audio/*,.wav,.mp3,.ogg,.m4a,.webm"
      className="hidden"
      onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = '';

        if (!file) {
          return;
        }

        if (file.size > MAX_CUSTOM_SAMPLE_BYTES) {
          onSetSampleStatus(`Sample is too large. Keep it under ${(MAX_CUSTOM_SAMPLE_BYTES / 1_000_000).toFixed(1)} MB.`);
          return;
        }

        const reader = new FileReader();
        reader.onload = () => {
          const result = typeof reader.result === 'string' ? reader.result : null;
          if (!result || !result.startsWith('data:audio/')) {
            onSetSampleStatus('Could not read that file as audio.');
            return;
          }

          void detectSampleRootNote(file).catch(() => null).then((rootNote) => {
            startTransition(() => {
              onSetTrackSource({
                customSampleDataUrl: result,
                customSampleName: file.name,
                customSampleRootNote: rootNote ?? undefined,
              });
              onSetSampleStatus(rootNote
                ? `Loaded ${file.name}, tuned from ${rootNote}`
                : `Loaded ${file.name}. No clear pitch was found.`);
            });
          });
        };
        reader.onerror = () => {
          onSetSampleStatus('Could not import that file.');
        };
        reader.readAsDataURL(file);
      }}
      ref={fileInputRef}
      type="file"
    />
  </div>
);
