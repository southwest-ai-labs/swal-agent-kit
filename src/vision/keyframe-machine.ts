// @swal/agent-kit/vision — Automatic 4-keyframe dynamic rep state machine & static posture voice guide
import type {
  BiomechanicsMetrics,
  DynamicPhase,
  MovementPreset,
  PoseFrame,
  StaticViewSlot,
} from './types';

export interface MovementRule {
  preset: MovementPreset;
  label: string;
  /** 'flexion-peak' means angle decreases at peak (pull-up, squat, push-up, row); 'elevation-peak' means angle increases (wall-angels) */
  direction: 'flexion-peak' | 'elevation-peak';
  startThresholdDeg: number;
  eccentricMidDeg: number;
  inflectionThresholdDeg: number;
  lockoutReturnDeg: number;
  hysteresisDeg: number;
}

export const MOVEMENT_RULES: Record<MovementPreset, MovementRule> = {
  'pull-up': {
    preset: 'pull-up',
    label: 'Dominada (Pull-Up)',
    direction: 'flexion-peak',
    startThresholdDeg: 150,
    eccentricMidDeg: 118,
    inflectionThresholdDeg: 85,
    lockoutReturnDeg: 145,
    hysteresisDeg: 6,
  },
  'inverted-row': {
    preset: 'inverted-row',
    label: 'Remo australiano',
    direction: 'flexion-peak',
    startThresholdDeg: 150,
    eccentricMidDeg: 118,
    inflectionThresholdDeg: 88,
    lockoutReturnDeg: 145,
    hysteresisDeg: 6,
  },
  'push-up': {
    preset: 'push-up',
    label: 'Flexión (Push-Up)',
    direction: 'flexion-peak',
    startThresholdDeg: 152,
    eccentricMidDeg: 120,
    inflectionThresholdDeg: 90,
    lockoutReturnDeg: 148,
    hysteresisDeg: 6,
  },
  squat: {
    preset: 'squat',
    label: 'Sentadilla (Squat)',
    direction: 'flexion-peak',
    startThresholdDeg: 160,
    eccentricMidDeg: 128,
    inflectionThresholdDeg: 95,
    lockoutReturnDeg: 155,
    hysteresisDeg: 6,
  },
  'wall-angels': {
    preset: 'wall-angels',
    label: 'Ángeles en pared (Wall Angels)',
    direction: 'elevation-peak',
    startThresholdDeg: 65,
    eccentricMidDeg: 105,
    inflectionThresholdDeg: 145,
    lockoutReturnDeg: 75,
    hysteresisDeg: 6,
  },
};

export const PHASE_LABELS: Record<DynamicPhase, string> = {
  start: '1. Inicio',
  eccentric: '2. Mitad recorrido',
  inflection: '3. Punto de máxima tensión',
  lockout: '4. Bloqueo / Cierre',
};

export const STATIC_SLOT_GUIDE: ReadonlyArray<{
  slot: StaticViewSlot;
  label: string;
  voicePrompt: string;
}> = [
  {
    slot: 'front',
    label: 'Vista Frontal',
    voicePrompt: 'Colócate de frente a la cámara, brazos relajados.',
  },
  {
    slot: 'profile-right',
    label: 'Perfil Derecho',
    voicePrompt: 'Gira de perfil derecho mirando al frente con postura natural.',
  },
  {
    slot: 'back',
    label: 'Vista Posterior',
    voicePrompt: 'Gira de espalda a la cámara manteniendo hombros relajados.',
  },
];

export function extractPrimaryAngle(
  preset: MovementPreset,
  metrics: BiomechanicsMetrics,
): number | null {
  const avgPair = (a: number | null, b: number | null) => {
    if (a !== null && b !== null) return (a + b) * 0.5;
    return a ?? b;
  };
  switch (preset) {
    case 'squat':
      return avgPair(metrics.leftKneeDeg, metrics.rightKneeDeg);
    case 'wall-angels':
      return avgPair(metrics.leftShoulderAbductionDeg, metrics.rightShoulderAbductionDeg);
    case 'pull-up':
    case 'inverted-row':
    case 'push-up':
    default:
      return avgPair(metrics.leftElbowDeg, metrics.rightElbowDeg);
  }
}

export interface KeyframeTrigger {
  phase: DynamicPhase;
  label: string;
  angleDeg: number;
  frame: PoseFrame;
  metrics: BiomechanicsMetrics;
}

/**
 * Deterministic 4-phase repetition keyframe state machine with EMA smoothing & hysteresis.
 * Emits each of ['start', 'eccentric', 'inflection', 'lockout'] at most once per capture run.
 */
export class DynamicKeyframeMachine {
  private readonly rule: MovementRule;
  private readonly alpha: number;
  private smoothedAngle: number | null = null;
  private stage: 'waiting-start' | 'waiting-eccentric' | 'waiting-inflection' | 'waiting-lockout' | 'complete' =
    'waiting-start';
  private peakAngle: number | null = null;
  private peakFrame: { frame: PoseFrame; metrics: BiomechanicsMetrics } | null = null;
  private capturedPhases = new Set<DynamicPhase>();

  constructor(preset: MovementPreset, opts: { emaAlpha?: number } = {}) {
    this.rule = MOVEMENT_RULES[preset];
    this.alpha = opts.emaAlpha ?? 0.45;
  }

  get currentStage() {
    return this.stage;
  }

  get isComplete(): boolean {
    return this.stage === 'complete';
  }

  get capturedCount(): number {
    return this.capturedPhases.size;
  }

  reset(): void {
    this.smoothedAngle = null;
    this.stage = 'waiting-start';
    this.peakAngle = null;
    this.peakFrame = null;
    this.capturedPhases.clear();
  }

  push(frame: PoseFrame, metrics: BiomechanicsMetrics): KeyframeTrigger | null {
    if (this.stage === 'complete') return null;
    const rawAngle = extractPrimaryAngle(this.rule.preset, metrics);
    if (rawAngle === null) return null;

    const angle =
      this.smoothedAngle === null
        ? rawAngle
        : this.alpha * rawAngle + (1 - this.alpha) * this.smoothedAngle;
    this.smoothedAngle = angle;

    const isFlexion = this.rule.direction === 'flexion-peak';

    if (this.stage === 'waiting-start') {
      const ready = isFlexion
        ? angle >= this.rule.startThresholdDeg
        : angle <= this.rule.startThresholdDeg;
      if (ready) {
        this.stage = 'waiting-eccentric';
        this.capturedPhases.add('start');
        return {
          phase: 'start',
          label: PHASE_LABELS.start,
          angleDeg: Math.round(angle * 10) / 10,
          frame,
          metrics,
        };
      }
      return null;
    }

    if (this.stage === 'waiting-eccentric') {
      const crossedMid = isFlexion
        ? angle <= this.rule.eccentricMidDeg
        : angle >= this.rule.eccentricMidDeg;
      if (crossedMid) {
        this.stage = 'waiting-inflection';
        this.peakAngle = angle;
        this.peakFrame = { frame, metrics };
        this.capturedPhases.add('eccentric');
        return {
          phase: 'eccentric',
          label: PHASE_LABELS.eccentric,
          angleDeg: Math.round(angle * 10) / 10,
          frame,
          metrics,
        };
      }
      return null;
    }

    if (this.stage === 'waiting-inflection') {
      // Track deepest point until trajectory reverses by hysteresisDeg past inflectionThresholdDeg
      const isDeeper =
        this.peakAngle === null || (isFlexion ? angle < this.peakAngle : angle > this.peakAngle);
      if (isDeeper) {
        this.peakAngle = angle;
        this.peakFrame = { frame, metrics };
      }

      const reachedPeakZone =
        this.peakAngle !== null &&
        (isFlexion
          ? this.peakAngle <= this.rule.inflectionThresholdDeg
          : this.peakAngle >= this.rule.inflectionThresholdDeg);

      const reversed =
        this.peakAngle !== null &&
        (isFlexion
          ? angle >= this.peakAngle + this.rule.hysteresisDeg
          : angle <= this.peakAngle - this.rule.hysteresisDeg);

      if (reachedPeakZone && reversed && this.peakFrame && this.peakAngle !== null) {
        this.stage = 'waiting-lockout';
        this.capturedPhases.add('inflection');
        const bestAngle = Math.round(this.peakAngle * 10) / 10;
        const best = this.peakFrame;
        return {
          phase: 'inflection',
          label: PHASE_LABELS.inflection,
          angleDeg: bestAngle,
          frame: best.frame,
          metrics: best.metrics,
        };
      }
      return null;
    }

    if (this.stage === 'waiting-lockout') {
      const lockedOut = isFlexion
        ? angle >= this.rule.lockoutReturnDeg
        : angle <= this.rule.lockoutReturnDeg;
      if (lockedOut) {
        this.stage = 'complete';
        this.capturedPhases.add('lockout');
        return {
          phase: 'lockout',
          label: PHASE_LABELS.lockout,
          angleDeg: Math.round(angle * 10) / 10,
          frame,
          metrics,
        };
      }
    }

    return null;
  }
}

/**
 * Pure step sequencer for static posture capture with voice countdown prompts.
 */
export class StaticPostureGuide {
  private index = 0;

  get currentStep() {
    return STATIC_SLOT_GUIDE[this.index] ?? null;
  }

  get totalSteps(): number {
    return STATIC_SLOT_GUIDE.length;
  }

  get completedSteps(): number {
    return this.index;
  }

  get isComplete(): boolean {
    return this.index >= STATIC_SLOT_GUIDE.length;
  }

  getCountdownCue(secondsLeft: number): string {
    const step = this.currentStep;
    if (!step) return 'Captura de postura completada.';
    if (secondsLeft >= 3) return `${step.voicePrompt} Tres.`;
    if (secondsLeft === 2) return 'Dos.';
    if (secondsLeft === 1) return 'Uno.';
    return `Foto de ${step.label} capturada.`;
  }

  advance(): StaticViewSlot | null {
    const captured = this.currentStep?.slot ?? null;
    if (this.index < STATIC_SLOT_GUIDE.length) {
      this.index += 1;
    }
    return captured;
  }

  reset(): void {
    this.index = 0;
  }
}
