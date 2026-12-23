import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  AudioWaveform,
  BookOpen,
  ChevronDown,
  Coffee,
  Disc3,
  FileInput,
  FolderOpen,
  HardDrive,
  Play,
  Plus,
  Search,
  Shuffle,
  Sparkles,
  X,
} from 'lucide-react';

import { useAudio } from '../context/AudioContext';
import { hasAnyNotes, type SessionTemplateId } from '../project/schema';
import { loadRecordedNotePresets, subscribeRecordedNotePresets, type RecordedNotePreset } from '../services/recordedNoteLibrary';
import { type StartOption, START_OPTIONS, FEATURED_IDS, FEATURED_POOL } from './launchpadScenes';

const SUPPORT_URL = 'https://buymeacoffee.com/captainarm1';
const FEATURED_DAY_INDEX = Math.floor(Date.now() / 86_400_000);
type LibraryFilterId = 'featured' | 'all' | 'club' | 'hooks' | 'drift' | 'acoustic' | 'clean';

interface LaunchpadProps {
  isOpen: boolean;
  onClose: () => void;
  onImportMidi: () => void;
  onPlayDemo: (templateId: SessionTemplateId) => void;
  onSelectTemplate: (templateId: SessionTemplateId) => void;
  onStartGuide: () => void;
  onTranscribeSong: () => void;
}



const pickDailyFeatured = (dayIndex: number): SessionTemplateId => {
  const total = FEATURED_POOL.reduce((sum, entry) => sum + entry.weight, 0);
  // A cheap deterministic hash of the day index gives a stable per-day pick.
  let hash = (dayIndex * 2654435761) >>> 0;
  hash = (hash ^ (hash >>> 13)) >>> 0;
  let target = (hash / 4294967296) * total;
  for (const entry of FEATURED_POOL) {
    target -= entry.weight;
    if (target < 0) return entry.id;
  }
  return FEATURED_POOL[0].id;
};

const LIBRARY_FILTERS: Array<{ id: LibraryFilterId; label: string }> = [
  { id: 'featured', label: 'Featured' },
  { id: 'all', label: 'All scenes' },
  { id: 'club', label: 'Club' },
  { id: 'hooks', label: 'Hooks' },
  { id: 'drift', label: 'Drift' },
  { id: 'acoustic', label: 'Acoustic' },
  { id: 'clean', label: 'Clean start' },
];

const matchesLibraryFilter = (option: StartOption, filterId: LibraryFilterId) => {
  switch (filterId) {
    case 'featured':
      return FEATURED_IDS.includes(option.id);
    case 'club':
      return option.id === 'club-horizon' || option.id === 'beat-lab' || option.id === 'pulse-rider'
        || option.id === 'midnight-trap' || option.id === 'neon-breaks' || option.id === 'sunset-house'
        || option.id === 'palm-hour' || option.id === 'pirate-radio' || option.id === 'saturday-lights'
        || option.id === 'brass-district';
    case 'hooks':
      return option.id === 'night-transit' || option.id === 'starlight-parade' || option.id === 'synthwave-drive' || option.id === 'crystal-garden';
    case 'drift':
      return option.id === 'lofi-sunday' || option.id === 'ambient-drift' || option.id === 'velvet-suite'
        || option.id === 'late-hours';
    case 'acoustic':
      return option.id === 'velvet-suite' || option.id === 'crystal-garden' || option.id === 'twilight-frame'
        || option.id === 'late-hours';
    case 'clean':
      return option.id === 'blank-grid';
    case 'all':
    default:
      return true;
  }
};

const matchesLibraryQuery = (option: StartOption, query: string) => {
  if (!query) {
    return true;
  }

  const haystack = `${option.label} ${option.genre} ${option.focus} ${option.body} ${option.bpm}`.toLowerCase();
  return haystack.includes(query.trim().toLowerCase());
};

const formatStoredRelative = (iso: string) => {
  try {
    const then = new Date(iso).getTime();
    if (!Number.isFinite(then)) {
      return iso;
    }
    const diff = Date.now() - then;
    const minutes = Math.floor(diff / 60000);
    if (minutes < 1) {
      return 'just now';
    }
    if (minutes < 60) {
      return `${minutes}m ago`;
    }
    const hours = Math.floor(minutes / 60);
    if (hours < 24) {
      return `${hours}h ago`;
    }
    const days = Math.floor(hours / 24);
    if (days < 30) {
      return `${days}d ago`;
    }
    return new Date(iso).toLocaleDateString();
  } catch {
    return iso;
  }
};

export const Launchpad = ({
  isOpen,
  onClose,
  onImportMidi,
  onPlayDemo,
  onSelectTemplate,
  onStartGuide,
  onTranscribeSong,
}: LaunchpadProps) => {
  const {
    loadScoresheet,
    projectName,
    saveScoresheet,
    scoresheets,
    tracks,
  } = useAudio();
  const [libraryFilter, setLibraryFilter] = useState<LibraryFilterId>('featured');
  const [libraryQuery, setLibraryQuery] = useState('');
  const [sceneBrowserOpen, setSceneBrowserOpen] = useState(false);
  const [recordedNotes, setRecordedNotes] = useState<RecordedNotePreset[]>(loadRecordedNotePresets);
  const [scoresheetName, setScoresheetName] = useState(() => ({ projectName, value: projectName }));
  const [storageFlash, setStorageFlash] = useState<'saved' | null>(null);
  const recommended = useMemo(
    () => {
      const featuredId = pickDailyFeatured(FEATURED_DAY_INDEX);
      return START_OPTIONS.find((option) => option.id === featuredId)
        ?? START_OPTIONS.find((option) => option.id === 'night-transit')
        ?? START_OPTIONS[0];
    },
    [],
  );
  const blankGrid = useMemo(
    () => START_OPTIONS.find((option) => option.id === 'blank-grid') ?? START_OPTIONS.at(-1) ?? START_OPTIONS[0],
    [],
  );
  const visibleOptions = useMemo(
    () => START_OPTIONS.filter((option) => matchesLibraryFilter(option, libraryFilter) && matchesLibraryQuery(option, libraryQuery)),
    [libraryFilter, libraryQuery],
  );
  const recentRecordedNotes = useMemo(() => recordedNotes.slice(0, 4), [recordedNotes]);
  const hasWork = hasAnyNotes(tracks);

  const scoresheetDraft = scoresheetName.projectName === projectName ? scoresheetName.value : projectName;

  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }

    return subscribeRecordedNotePresets(setRecordedNotes);
  }, [isOpen]);

  useEffect(() => {
    if (!storageFlash) {
      return undefined;
    }

    const timeoutId = window.setTimeout(() => setStorageFlash(null), 1600);
    return () => window.clearTimeout(timeoutId);
  }, [storageFlash]);

  const surpriseMe = () => {
    const eligible = START_OPTIONS.filter((option) => option.id !== 'blank-grid');
    const choice = eligible[Math.floor(Math.random() * eligible.length)];
    onSelectTemplate(choice.id);
  };

  const saveCurrentSnapshot = () => {
    const nextName = scoresheetDraft.trim();
    if (!nextName) {
      return;
    }

    saveScoresheet(nextName);
    setStorageFlash('saved');
  };

  const openScoresheetFromLibrary = (id: string) => {
    loadScoresheet(id);
    onClose();
  };

  if (!isOpen) {
    return null;
  }

  return (
    <section className="launchpad-panel mx-auto grid max-w-[1240px] content-start gap-6 border border-[var(--border-strong)] px-5 py-6 md:min-h-[calc(100vh-1.5rem)] md:px-8 md:py-8">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-[var(--accent-strong)]">
          <Disc3 className="h-4 w-4" />
          <span className="section-label text-[var(--accent-strong)]">Library</span>
        </div>
        <div className="flex min-w-0 items-center gap-2">
        {hasWork ? (
          <button
            className="control-chip flex min-h-9 min-w-0 items-center gap-2 px-3 text-[12px] font-medium"
            data-active="true"
            data-ui-sound="nav"
            onClick={onClose}
            type="button"
          >
            <span className="truncate">Back to {projectName}</span>
          </button>
        ) : null}
        <button
          aria-label="Close launchpad"
          className="ghost-icon-button flex h-9 w-9 items-center justify-center"
          onClick={onClose}
          title="Close"
          type="button"
        >
          <X className="h-4 w-4" />
        </button>
        </div>
      </div>

      {/* The side column joins at lg rather than xl: below that it fell under
          the scene list and added another screen of scrolling before the
          reference material it holds. */}
      <div className="grid gap-7 lg:grid-cols-[minmax(0,1.08fr)_320px] lg:items-start xl:grid-cols-[minmax(0,1.08fr)_360px]">
        <div className="min-w-0 grid gap-6">
          <div className="border-b border-[var(--border-soft)] pb-4 md:pb-5">
            <h1 className="text-[clamp(1.6rem,2.6vw,2.3rem)] font-semibold leading-tight tracking-[-0.03em]">
              Start a track
            </h1>
            <p className="mt-2 max-w-[64ch] text-sm leading-6 text-[var(--text-secondary)]">
              Open a finished scene and change it, or begin with your own notes or audio. Your work is saved in this browser.
            </p>
          </div>

          <div className="grid gap-3 lg:grid-cols-[minmax(0,1.12fr)_minmax(0,0.88fr)]">
            <div className="grid content-start gap-2">
              <PrimaryStartCard
                badge="Featured scene"
                body="A finished arrangement. Every part can be changed."
                eyebrow={`${recommended.genre} · ${recommended.bpm} BPM`}
                mark={recommended.mark}
                onClick={() => onSelectTemplate(recommended.id)}
                swatch={recommended.swatch}
                title={recommended.label}
              />
              <button
                className="flex items-center justify-center gap-2 rounded-[3px] border border-[var(--accent)] bg-[rgba(72,228,255,0.12)] px-4 py-2.5 text-[12px] font-semibold uppercase tracking-[0.14em] text-[var(--accent-strong)] transition-colors hover:bg-[rgba(72,228,255,0.2)]"
                data-ui-sound="tab"
                onClick={() => onPlayDemo(recommended.id)}
                type="button"
              >
                <Play className="h-3.5 w-3.5" />
                Open and play it
              </button>
            </div>

            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-1">
              <SecondaryStartCard
                body="Six empty lanes, no notes."
                mark={blankGrid.mark}
                onClick={() => onSelectTemplate(blankGrid.id)}
                swatch={blankGrid.swatch}
                title={blankGrid.label}
              />
              <SecondaryStartCard
                body="Open the notes from a .mid file."
                icon={<FileInput className="h-4 w-4" />}
                onClick={onImportMidi}
                title="Import MIDI"
              />
              <SecondaryStartCard
                body="Hum, sing, or play one line and get notes."
                icon={<AudioWaveform className="h-4 w-4" />}
                onClick={onTranscribeSong}
                title="Transcribe a melody"
              />
              <SecondaryStartCard
                body="Eight steps through the main controls."
                icon={<Sparkles className="h-4 w-4" />}
                onClick={onStartGuide}
                title="Take the tour"
              />
            </div>
          </div>

          <section className="surface-panel-strong launch-session-stack px-4 py-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="section-label">More scenes</div>
                <div className="mt-2 text-sm font-medium text-[var(--text-primary)]">
                  {START_OPTIONS.length} starting points in different genres and tempos.
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  className="control-chip flex items-center gap-2 px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.14em]"
                  data-ui-sound="tab"
                  onClick={surpriseMe}
                  title="Pick a random starter scene"
                  type="button"
                >
                  <Shuffle className="h-3.5 w-3.5" />
                  Surprise me
                </button>
                <button
                  aria-expanded={sceneBrowserOpen}
                  className="control-chip flex items-center gap-2 px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.14em]"
                  data-active={sceneBrowserOpen}
                  data-ui-sound="tab"
                  onClick={() => setSceneBrowserOpen((open) => !open)}
                  type="button"
                >
                  {sceneBrowserOpen ? 'Hide catalog' : `Browse ${START_OPTIONS.length} scenes`}
                  <ChevronDown className={`h-3.5 w-3.5 transition-transform ${sceneBrowserOpen ? 'rotate-180' : ''}`} />
                </button>
              </div>
            </div>

            {sceneBrowserOpen ? <div className="mt-4 grid gap-3 xl:grid-cols-[minmax(0,1fr)_auto] xl:items-end">
              <label className="grid gap-2">
                <span className="section-label">Search scenes</span>
                <div className="launchpad-search-row">
                  <Search className="h-4 w-4 text-[var(--text-tertiary)]" />
                  <input
                    className="control-field h-10 w-full border-0 bg-transparent px-0 text-[13px] text-[var(--text-primary)] focus:outline-none"
                    onChange={(event) => setLibraryQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && visibleOptions.length > 0) {
                        event.preventDefault();
                        onSelectTemplate(visibleOptions[0].id);
                      }
                    }}
                    placeholder="Search name, feel, or BPM"
                    value={libraryQuery}
                  />
                </div>
              </label>

              <div className="flex flex-wrap gap-2 xl:justify-end">
                {LIBRARY_FILTERS.map((filter) => (
                  <button
                    className="control-chip px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.14em]"
                    data-active={libraryFilter === filter.id}
                    data-ui-sound="tab"
                    key={filter.id}
                    onClick={() => setLibraryFilter(filter.id)}
                    type="button"
                  >
                    {filter.label}
                  </button>
                ))}
              </div>
            </div> : null}

            {sceneBrowserOpen ? <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-soft)] pb-3 text-[11px] leading-5 text-[var(--text-secondary)]">
              <span>
                {visibleOptions.length} {visibleOptions.length === 1 ? 'scene' : 'scenes'} match the current browser.
                {libraryQuery && visibleOptions.length > 0 ? ' Press Enter to open the top scene.' : ''}
              </span>
              {libraryQuery ? (
                <button
                  className="control-chip px-3 py-1.5 text-[10px] font-semibold uppercase tracking-[0.14em]"
                  data-ui-sound="tab"
                  onClick={() => setLibraryQuery('')}
                  type="button"
                >
                  Clear search
                </button>
              ) : null}
            </div> : null}

            {/* Scenes tile into columns as the panel widens, so a full
                library stays scannable instead of running past a thousand
                pixels of scrolling. */}
            {sceneBrowserOpen ? <div className="mt-4 grid gap-2 sm:grid-cols-2 2xl:grid-cols-3">
              {visibleOptions.length > 0 ? visibleOptions.map((option) => (
                <TemplateCard key={option.id} option={option} onSelect={onSelectTemplate} highlight={option.id === recommended.id} />
              )) : (
                <div className="rounded-[3px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.02)] px-4 py-4 text-[12px] leading-6 text-[var(--text-secondary)]">
                  No scenes match that search yet. Try a broader term like house, ambient, pop, or a BPM like 110.
                </div>
              )}
            </div> : null}
          </section>
        </div>

        <aside className="surface-panel-strong px-4 py-4">
          <section className="grid gap-3">
            <div className="rounded-[3px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.025)] px-3 py-3">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="section-label">Saved sessions</div>
                  <div className="mt-1 text-[11px] leading-5 text-[var(--text-secondary)]">
                    Whole projects: notes, sounds, arrangement, and mix.
                  </div>
                </div>
                <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-tertiary)]">
                  {scoresheets.length}
                </span>
              </div>

              {scoresheets.length > 0 ? (
                <div className="mt-3 grid max-h-[264px] gap-2 overflow-y-auto">
                  {scoresheets.map((sheet) => (
                    <button
                      className="flex items-center justify-between gap-3 rounded-[2px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.02)] px-3 py-2 text-left transition-colors hover:bg-[rgba(255,255,255,0.04)]"
                      data-ui-sound="nav"
                      key={sheet.id}
                      onClick={() => openScoresheetFromLibrary(sheet.id)}
                      type="button"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-[12px] font-semibold text-[var(--text-primary)]">{sheet.name}</div>
                        <div className="mt-1 font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-tertiary)]">
                          Saved {formatStoredRelative(sheet.savedAt)}
                        </div>
                      </div>
                      <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                    </button>
                  ))}
                </div>
              ) : (
                <div className="mt-3 rounded-[2px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.02)] px-3 py-3 text-[11px] leading-5 text-[var(--text-secondary)]">
                  None yet.
                </div>
              )}
            </div>

            <div className="rounded-[3px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.025)] px-3 py-3">
              <div className="flex items-center gap-2 text-[var(--text-primary)]">
                <HardDrive className="h-4 w-4 text-[var(--accent)]" />
                <span className="section-label">Save a copy</span>
              </div>
              <p className="mt-2 text-[11px] leading-5 text-[var(--text-secondary)]">
                Your open project saves by itself. A named copy lets you come back to this version.
              </p>
              <div className="mt-3 grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] xl:grid-cols-1">
                <input
                  aria-label="Name for the saved session"
                  className="control-field h-10 px-3 text-sm"
                  onChange={(event) => setScoresheetName({ projectName, value: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      saveCurrentSnapshot();
                    }
                  }}
                  placeholder="Name this copy"
                  value={scoresheetDraft}
                />
                <button
                  className="control-chip flex items-center justify-center gap-2 px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.14em]"
                  data-active={storageFlash === 'saved' ? 'true' : 'false'}
                  data-ui-sound="action"
                  disabled={!scoresheetDraft.trim()}
                  onClick={saveCurrentSnapshot}
                  type="button"
                >
                  {storageFlash === 'saved' ? <BookOpen className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
                  {storageFlash === 'saved' ? 'Saved' : 'Save copy'}
                </button>
              </div>
            </div>

            {recentRecordedNotes.length > 0 ? (
              <div className="rounded-[3px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.025)] px-3 py-3">
                <div className="section-label">Captured notes</div>
                <div className="mt-3 flex flex-wrap gap-2">
                  {recentRecordedNotes.map((note) => (
                    <div
                      className="rounded-[2px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.02)] px-2.5 py-2"
                      key={note.id}
                    >
                      <div className="text-[11px] font-semibold text-[var(--text-primary)]">{note.name}</div>
                      <div className="mt-1 font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-tertiary)]">
                        {note.note} · {note.trackType}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </section>

          <div className="mt-5 flex flex-wrap gap-2 border-t border-[var(--border-soft)] pt-4">
            <a
              className="control-chip inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-[var(--text-primary)]"
              data-ui-sound="action"
              href={SUPPORT_URL}
              rel="noreferrer noopener"
              target="_blank"
            >
              <Coffee className="h-4 w-4" />
              Buy me a coffee
            </a>
          </div>
        </aside>
      </div>
    </section>
  );
};

const PrimaryStartCard = ({
  badge,
  body,
  eyebrow,
  mark,
  onClick,
  swatch,
  title,
}: {
  badge: string;
  body: string;
  eyebrow: string;
  mark: string;
  onClick: () => void;
  swatch: [string, string, string];
  title: string;
}) => (
  <button
    className="launchpad-primary-card group text-left"
    onClick={onClick}
    type="button"
  >
    <span className="launchpad-primary-line" style={{ background: `linear-gradient(90deg, ${swatch[0]}, ${swatch[1]}, ${swatch[2]})` }} />
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <div className="section-label text-[var(--accent-strong)]">{badge}</div>
        <h2 className="mt-3 text-[28px] leading-[1.02] tracking-[-0.04em] text-[var(--text-primary)]">{title}</h2>
        <div className="mt-3 font-mono text-[11px] uppercase tracking-[0.14em] text-[var(--accent)]">{eyebrow}</div>
      </div>
      <span
        className="launchpad-mark-box"
        style={{
          background: `${swatch[0]}14`,
          borderColor: `${swatch[0]}55`,
        }}
      >
        {mark}
      </span>
    </div>
    <p className="mt-4 max-w-[46ch] text-[13px] leading-6 text-[var(--text-secondary)]">{body}</p>
    <div className="mt-5 flex items-center gap-2 text-[12px] font-semibold uppercase tracking-[0.14em] text-[var(--text-primary)]">
      <span>Open scene</span>
      <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
    </div>
  </button>
);

const SecondaryStartCard = ({
  body,
  icon,
  mark,
  onClick,
  swatch,
  title,
}: {
  body: string;
  icon?: React.ReactNode;
  mark?: string;
  onClick: () => void;
  swatch?: [string, string, string];
  title: string;
}) => (
  <button
    className="launchpad-secondary-card group flex items-center gap-3 text-left"
    onClick={onClick}
    type="button"
  >
    <span
      className="launchpad-mark-box"
      style={swatch ? {
        background: `${swatch[0]}14`,
        borderColor: `${swatch[0]}55`,
      } : undefined}
    >
      {icon ?? mark}
    </span>
    <span className="min-w-0 flex-1">
      <span className="block text-sm font-semibold text-[var(--text-primary)]">{title}</span>
      <span className="mt-0.5 block text-[12px] leading-[1.4] text-[var(--text-secondary)]">{body}</span>
    </span>
    <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-tertiary)] transition-transform group-hover:translate-x-0.5 group-hover:text-[var(--text-primary)]" />
  </button>
);

interface TemplateCardProps {
  option: StartOption;
  onSelect: (id: SessionTemplateId) => void;
  highlight?: boolean;
}

const TemplateCard: React.FC<TemplateCardProps> = ({
  option,
  onSelect,
  highlight = false,
}) => (
  <button
    className="launchpad-template-card session-card group relative grid gap-2 overflow-hidden px-4 py-3 text-left transition-colors"
    data-highlight={highlight ? 'true' : 'false'}
    data-ui-sound="nav"
    onClick={() => onSelect(option.id)}
    type="button"
  >
    <span
      aria-hidden
      className="absolute inset-x-0 top-0 h-[3px]"
      style={{
        background: `linear-gradient(90deg, ${option.swatch[0]}, ${option.swatch[1]}, ${option.swatch[2]})`,
        opacity: highlight ? 0.92 : 0.6,
      }}
    />
    <div className="flex items-center justify-between gap-3">
      <div className="flex items-center gap-3">
        <span
          className="launchpad-mark-box"
          style={{
            background: `${option.swatch[0]}14`,
            borderColor: `${option.swatch[0]}55`,
          }}
        >
          <span className="font-mono text-[11px] font-semibold tracking-[0.08em] text-[var(--text-primary)]">{option.mark}</span>
        </span>
        <div className="min-w-0">
          <div className="text-sm font-semibold text-[var(--text-primary)]">{option.label}</div>
          <div className="mt-1 flex items-center gap-2 text-[11px] uppercase tracking-[0.14em] text-[var(--accent)]">
            <span>{option.genre}</span>
            <span className="text-[var(--text-tertiary)]">·</span>
            <span className="font-mono text-[10px] text-[var(--text-tertiary)]">{option.bpm} BPM</span>
          </div>
        </div>
      </div>
      <span className="text-xs text-[var(--text-tertiary)] transition-colors group-hover:text-[var(--text-primary)]">
        Open
      </span>
    </div>
    <div className="text-[12px] leading-5 text-[var(--text-secondary)]">{option.body}</div>
  </button>
);
