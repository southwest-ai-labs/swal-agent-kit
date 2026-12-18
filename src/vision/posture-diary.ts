// @swal/agent-kit/vision — Portable Posture Progress Diary model & objective degree trend math (FEAT-056)
import { newId } from '../safety';
import type {
  BiomechanicsMetrics,
  CaptureMode,
  CaptureSessionPackage,
  MovementPreset,
  PrivacyLevel,
} from './types';

export const MAX_POSTURE_DIARY_ENTRIES = 60;
export const MAX_THUMBNAIL_CHARS = 48_000; // cap optional blurred thumbnail to keep encrypted backup lightweight

export interface PostureDiaryEntry {
  id: string;
  recordedAt: string;
  mode: CaptureMode;
  movementPreset?: MovementPreset;
  privacyLevel: PrivacyLevel;
  keyframeCount: number;
  metrics: {
    cranioCervicalDeg: number | null;
    shoulderSlopeDeg: number | null;
    trunkLeanDeg: number | null;
    hipTiltDeg: number | null;
    leftElbowDeg: number | null;
    rightElbowDeg: number | null;
    confidence: number;
  };
  summary: string;
  notes?: string;
  /** Optional small locally face-blurred thumbnail (NEVER unblurred raw photo) */
  blurredThumbnail?: string;
}

export interface MetricDelta {
  baseline: number | null;
  latest: number | null;
  /** Negative delta means closer to 0° neutral vertical/horizontal alignment (improvement) */
  deltaDeg: number | null;
  direction: 'improved' | 'stable' | 'regressed' | 'unknown';
}

export interface PostureTrendReport {
  totalEntries: number;
  baselineDate: string | null;
  latestDate: string | null;
  daysBetween: number;
  cranioCervical: MetricDelta;
  shoulderSlope: MetricDelta;
  trunkLean: MetricDelta;
}

export function createDiaryEntryFromSession(
  session: CaptureSessionPackage,
  opts: {
    summary?: string;
    notes?: string;
    includeBlurredThumbnail?: boolean;
    now?: string;
  } = {},
): PostureDiaryEntry {
  const m = session.aggregateMetrics;
  let blurredThumbnail: string | undefined;

  if (opts.includeBlurredThumbnail) {
    const candidate = session.keyframes.find((k) => k.blurredDataUrl)?.blurredDataUrl;
    if (candidate && candidate.length <= MAX_THUMBNAIL_CHARS) {
      blurredThumbnail = candidate;
    }
  }

  return {
    id: newId('pdiary'),
    recordedAt: opts.now ?? session.createdAt ?? new Date().toISOString(),
    mode: session.mode,
    movementPreset: session.movementPreset,
    privacyLevel: session.privacyLevel,
    keyframeCount: session.keyframes.length,
    metrics: {
      cranioCervicalDeg: m.cranioCervicalDeg,
      shoulderSlopeDeg: m.shoulderSlopeDeg,
      trunkLeanDeg: m.trunkLeanDeg,
      hipTiltDeg: m.hipTiltDeg,
      leftElbowDeg: m.leftElbowDeg,
      rightElbowDeg: m.rightElbowDeg,
      confidence: m.confidence,
    },
    summary:
      opts.summary?.trim() ||
      `Cuello ${m.cranioCervicalDeg ?? '—'}° · Hombros ${m.shoulderSlopeDeg ?? '—'}° · Tronco ${m.trunkLeanDeg ?? '—'}°`,
    notes: opts.notes?.trim() ? opts.notes.trim().slice(0, 240) : undefined,
    ...(blurredThumbnail ? { blurredThumbnail } : {}),
  };
}

function compareAlignmentMetric(baseline: number | null, latest: number | null): MetricDelta {
  if (baseline === null || latest === null) {
    return { baseline, latest, deltaDeg: null, direction: 'unknown' };
  }
  const delta = Math.round((latest - baseline) * 10) / 10;
  let direction: MetricDelta['direction'] = 'stable';
  if (delta <= -1.5) direction = 'improved';
  else if (delta >= 1.5) direction = 'regressed';
  return { baseline, latest, deltaDeg: delta, direction };
}

/**
 * Compares the oldest baseline entry against the latest entry (entries can be in any order).
 */
export function computePostureTrend(entries: readonly PostureDiaryEntry[]): PostureTrendReport {
  if (entries.length === 0) {
    const empty: MetricDelta = { baseline: null, latest: null, deltaDeg: null, direction: 'unknown' };
    return {
      totalEntries: 0,
      baselineDate: null,
      latestDate: null,
      daysBetween: 0,
      cranioCervical: empty,
      shoulderSlope: empty,
      trunkLean: empty,
    };
  }

  const sorted = [...entries].sort(
    (a, b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt),
  );
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const daysBetween = Math.max(
    0,
    Math.round((Date.parse(last.recordedAt) - Date.parse(first.recordedAt)) / 86_400_000),
  );

  return {
    totalEntries: sorted.length,
    baselineDate: first.recordedAt,
    latestDate: last.recordedAt,
    daysBetween,
    cranioCervical: compareAlignmentMetric(
      first.metrics.cranioCervicalDeg,
      last.metrics.cranioCervicalDeg,
    ),
    shoulderSlope: compareAlignmentMetric(
      first.metrics.shoulderSlopeDeg,
      last.metrics.shoulderSlopeDeg,
    ),
    trunkLean: compareAlignmentMetric(
      first.metrics.trunkLeanDeg,
      last.metrics.trunkLeanDeg,
    ),
  };
}

export function sortDiaryNewestFirst(entries: readonly PostureDiaryEntry[]): PostureDiaryEntry[] {
  return [...entries]
    .sort((a, b) => Date.parse(b.recordedAt) - Date.parse(a.recordedAt))
    .slice(0, MAX_POSTURE_DIARY_ENTRIES);
}

export function extractMetricsSnapshot(metrics: BiomechanicsMetrics): PostureDiaryEntry['metrics'] {
  return {
    cranioCervicalDeg: metrics.cranioCervicalDeg,
    shoulderSlopeDeg: metrics.shoulderSlopeDeg,
    trunkLeanDeg: metrics.trunkLeanDeg,
    hipTiltDeg: metrics.hipTiltDeg,
    leftElbowDeg: metrics.leftElbowDeg,
    rightElbowDeg: metrics.rightElbowDeg,
    confidence: metrics.confidence,
  };
}
