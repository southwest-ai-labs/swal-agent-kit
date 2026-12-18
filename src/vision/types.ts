// @swal/agent-kit/vision — Portable camera pose 3D, keyframe & local privacy contracts (ADR-006)

export interface PoseLandmark3D {
  x: number;
  y: number;
  z: number;
  visibility?: number;
}

export interface PoseFrame {
  timestampMs: number;
  /** Normalized 2D image coordinates (x, y in 0..1) */
  landmarks: PoseLandmark3D[];
  /** Metric 3D coordinates centered at hip midpoint (meters) */
  worldLandmarks?: PoseLandmark3D[];
}

export type PrivacyLevel = 'metrics-svg-only' | 'face-blurred' | 'full-overlay';

export type CaptureMode = 'static-posture' | 'dynamic-movement';

export type StaticViewSlot = 'front' | 'profile-right' | 'back' | 'profile-left';

export type DynamicPhase = 'start' | 'eccentric' | 'inflection' | 'lockout';

export type MovementPreset = 'pull-up' | 'inverted-row' | 'squat' | 'wall-angels' | 'push-up';

export interface BiomechanicsMetrics {
  /** Forward-head / neck inclination from vertical in degrees (0 = aligned ear over shoulder) */
  cranioCervicalDeg: number | null;
  /** Left vs right shoulder vertical tilt in degrees (0 = level shoulders) */
  shoulderSlopeDeg: number | null;
  /** Upper torso inclination from vertical in degrees */
  trunkLeanDeg: number | null;
  /** Left vs right hip vertical tilt in degrees */
  hipTiltDeg: number | null;
  leftElbowDeg: number | null;
  rightElbowDeg: number | null;
  leftKneeDeg: number | null;
  rightKneeDeg: number | null;
  leftShoulderAbductionDeg: number | null;
  rightShoulderAbductionDeg: number | null;
  /** Average visibility confidence (0..1) of key landmarks */
  confidence: number;
  /** Non-medical motor alignment observations */
  motorCues: string[];
}

export interface FaceBlurBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CapturedKeyframe {
  id: string;
  label: string;
  phaseOrView: StaticViewSlot | DynamicPhase;
  timestampMs: number;
  metrics: BiomechanicsMetrics;
  landmarks2D: PoseLandmark3D[];
  /** Pure SVG skeleton (always available, 0 camera pixels) */
  svgSkeleton: string;
  /** Local canvas JPEG/WebP data URL with face automatically blurred */
  blurredDataUrl?: string;
  /** Local canvas JPEG/WebP data URL with full overlay */
  fullOverlayDataUrl?: string;
}

export interface CaptureSessionPackage {
  schema: 'swal/vision-capture-v1';
  id: string;
  createdAt: string;
  mode: CaptureMode;
  movementPreset?: MovementPreset;
  privacyLevel: PrivacyLevel;
  keyframes: CapturedKeyframe[];
  aggregateMetrics: BiomechanicsMetrics;
}

/** Standard 33-landmark MediaPipe Pose indices */
export const POSE_IDX = {
  NOSE: 0,
  LEFT_EYE_INNER: 1,
  LEFT_EYE: 2,
  LEFT_EYE_OUTER: 3,
  RIGHT_EYE_INNER: 4,
  RIGHT_EYE: 5,
  RIGHT_EYE_OUTER: 6,
  LEFT_EAR: 7,
  RIGHT_EAR: 8,
  MOUTH_LEFT: 9,
  MOUTH_RIGHT: 10,
  LEFT_SHOULDER: 11,
  RIGHT_SHOULDER: 12,
  LEFT_ELBOW: 13,
  RIGHT_ELBOW: 14,
  LEFT_WRIST: 15,
  RIGHT_WRIST: 16,
  LEFT_HIP: 23,
  RIGHT_HIP: 24,
  LEFT_KNEE: 25,
  RIGHT_KNEE: 26,
  LEFT_ANKLE: 27,
  RIGHT_ANKLE: 28,
} as const;

export const FACE_LANDMARK_INDICES: readonly number[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

export const SKELETON_EDGES: ReadonlyArray<readonly [number, number]> = [
  [POSE_IDX.LEFT_EAR, POSE_IDX.LEFT_SHOULDER],
  [POSE_IDX.RIGHT_EAR, POSE_IDX.RIGHT_SHOULDER],
  [POSE_IDX.LEFT_SHOULDER, POSE_IDX.RIGHT_SHOULDER],
  [POSE_IDX.LEFT_SHOULDER, POSE_IDX.LEFT_ELBOW],
  [POSE_IDX.LEFT_ELBOW, POSE_IDX.LEFT_WRIST],
  [POSE_IDX.RIGHT_SHOULDER, POSE_IDX.RIGHT_ELBOW],
  [POSE_IDX.RIGHT_ELBOW, POSE_IDX.RIGHT_WRIST],
  [POSE_IDX.LEFT_SHOULDER, POSE_IDX.LEFT_HIP],
  [POSE_IDX.RIGHT_SHOULDER, POSE_IDX.RIGHT_HIP],
  [POSE_IDX.LEFT_HIP, POSE_IDX.RIGHT_HIP],
  [POSE_IDX.LEFT_HIP, POSE_IDX.LEFT_KNEE],
  [POSE_IDX.LEFT_KNEE, POSE_IDX.LEFT_ANKLE],
  [POSE_IDX.RIGHT_HIP, POSE_IDX.RIGHT_KNEE],
  [POSE_IDX.RIGHT_KNEE, POSE_IDX.RIGHT_ANKLE],
];
