// @swal/agent-kit/vision — Lazy MediaPipe Pose 3D loader coordinated with GpuLeaseManager (ADR-005 & ADR-006)
import type { GpuLeaseManager } from '../runtime/gpu-lease';
import { POSE_IDX, type MovementPreset, type PoseFrame, type PoseLandmark3D } from './types';

export interface PoseDetectorPort {
  readonly backend: 'mediapipe-gpu' | 'mediapipe-cpu' | 'simulated';
  init(): Promise<void>;
  detectVideoFrame(video: HTMLVideoElement, timestampMs: number): PoseFrame | null;
  dispose(): Promise<void>;
}

interface MediaPipeTasksVisionLike {
  FilesetResolver: {
    forVisionTasks(wasmPath: string): Promise<unknown>;
  };
  PoseLandmarker: {
    createFromOptions(
      fileset: unknown,
      options: {
        baseOptions: { modelAssetPath: string; delegate?: 'GPU' | 'CPU' };
        runningMode: 'VIDEO';
        numPoses: number;
      },
    ): Promise<{
      detectForVideo(
        video: HTMLVideoElement,
        timestampMs: number,
      ): {
        landmarks?: PoseLandmark3D[][];
        worldLandmarks?: PoseLandmark3D[][];
      };
      close(): void;
    }>;
  };
}

export interface MediaPipeDetectorOptions {
  gpuLease?: GpuLeaseManager;
  wasmBaseUrl?: string;
  modelAssetUrl?: string;
  delegate?: 'GPU' | 'CPU';
  moduleLoader?: () => Promise<MediaPipeTasksVisionLike>;
}

const DEFAULT_WASM_URL =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm';
const DEFAULT_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

export class MediaPipePoseDetector implements PoseDetectorPort {
  private landmarker: {
    detectForVideo(
      video: HTMLVideoElement,
      timestampMs: number,
    ): { landmarks?: PoseLandmark3D[][]; worldLandmarks?: PoseLandmark3D[][] };
    close(): void;
  } | null = null;
  private unsubLease: (() => void) | null = null;
  private activeBackend: 'mediapipe-gpu' | 'mediapipe-cpu' = 'mediapipe-gpu';

  constructor(private readonly opts: MediaPipeDetectorOptions = {}) {
    if (opts.gpuLease) {
      this.unsubLease = opts.gpuLease.register('mediapipe', async () => {
        await this.closeLandmarkerOnly();
      });
    }
  }

  get backend(): 'mediapipe-gpu' | 'mediapipe-cpu' {
    return this.activeBackend;
  }

  async init(): Promise<void> {
    if (this.landmarker) return;

    await this.opts.gpuLease?.acquire('mediapipe');

    const loadMod =
      this.opts.moduleLoader ??
      (async () => {
        const pkg = '@mediapipe/tasks-vision';
        return (await import(/* @vite-ignore */ pkg)) as unknown as MediaPipeTasksVisionLike;
      });

    const mod = await loadMod();
    if (!mod?.FilesetResolver || !mod?.PoseLandmarker) {
      await this.opts.gpuLease?.release('mediapipe');
      throw new Error(
        'MEDIAPIPE_NOT_INSTALLED: Instala @mediapipe/tasks-vision para detección real en cámara o usa el Modo Demo.',
      );
    }

    const fileset = await mod.FilesetResolver.forVisionTasks(
      this.opts.wasmBaseUrl ?? DEFAULT_WASM_URL,
    );
    const delegate = this.opts.delegate ?? 'GPU';
    try {
      this.landmarker = await mod.PoseLandmarker.createFromOptions(fileset, {
        baseOptions: {
          modelAssetPath: this.opts.modelAssetUrl ?? DEFAULT_MODEL_URL,
          delegate,
        },
        runningMode: 'VIDEO',
        numPoses: 1,
      });
      this.activeBackend = delegate === 'GPU' ? 'mediapipe-gpu' : 'mediapipe-cpu';
    } catch {
      // Automatic fallback from GPU to CPU delegate
      this.landmarker = await mod.PoseLandmarker.createFromOptions(fileset, {
        baseOptions: {
          modelAssetPath: this.opts.modelAssetUrl ?? DEFAULT_MODEL_URL,
          delegate: 'CPU',
        },
        runningMode: 'VIDEO',
        numPoses: 1,
      });
      this.activeBackend = 'mediapipe-cpu';
    }
  }

  detectVideoFrame(video: HTMLVideoElement, timestampMs: number): PoseFrame | null {
    if (!this.landmarker) return null;
    const result = this.landmarker.detectForVideo(video, timestampMs);
    const landmarks = result.landmarks?.[0];
    if (!landmarks || landmarks.length < 29) return null;
    return {
      timestampMs,
      landmarks,
      worldLandmarks: result.worldLandmarks?.[0],
    };
  }

  private async closeLandmarkerOnly(): Promise<void> {
    if (this.landmarker) {
      try {
        this.landmarker.close();
      } catch {
        // ignore
      }
      this.landmarker = null;
    }
  }

  async dispose(): Promise<void> {
    await this.closeLandmarkerOnly();
    await this.opts.gpuLease?.release('mediapipe');
    this.unsubLease?.();
    this.unsubLease = null;
  }
}

/**
 * Generates deterministic synthetic 33-landmark 3D frames for offline demo mode & E2E verification.
 */
export function buildSyntheticPoseFrame(opts: {
  timestampMs: number;
  preset?: MovementPreset;
  /** 0 = start/extended, 1 = deepest inflection */
  progress?: number;
  forwardHeadDeg?: number;
  shoulderTiltDeg?: number;
}): PoseFrame {
  const progress = Math.max(0, Math.min(1, opts.progress ?? 0));
  const preset = opts.preset ?? 'pull-up';
  const fwdRad = ((opts.forwardHeadDeg ?? 14) * Math.PI) / 180;
  const tiltRad = ((opts.shoulderTiltDeg ?? 3) * Math.PI) / 180;

  const landmarks: PoseLandmark3D[] = Array.from({ length: 33 }, () => ({
    x: 0.5,
    y: 0.5,
    z: 0,
    visibility: 0.95,
  }));

  const shoulderY = 0.34;
  const shoulderDeltaY = Math.sin(tiltRad) * 0.12;
  const lSh = { x: 0.4, y: shoulderY - shoulderDeltaY, z: 0, visibility: 0.98 };
  const rSh = { x: 0.6, y: shoulderY + shoulderDeltaY, z: 0, visibility: 0.98 };

  // Face / Head landmarks (0..10) with realistic forward-head offset in Z
  const headCenterX = 0.5;
  const headCenterY = shoulderY - 0.14 * Math.cos(fwdRad);
  const headZ = -0.14 * Math.sin(fwdRad);

  landmarks[POSE_IDX.NOSE] = { x: headCenterX, y: headCenterY, z: headZ - 0.03, visibility: 0.98 };
  landmarks[POSE_IDX.LEFT_EYE_INNER] = { x: headCenterX - 0.015, y: headCenterY - 0.02, z: headZ - 0.02, visibility: 0.98 };
  landmarks[POSE_IDX.LEFT_EYE] = { x: headCenterX - 0.025, y: headCenterY - 0.02, z: headZ - 0.02, visibility: 0.98 };
  landmarks[POSE_IDX.LEFT_EYE_OUTER] = { x: headCenterX - 0.035, y: headCenterY - 0.02, z: headZ - 0.02, visibility: 0.98 };
  landmarks[POSE_IDX.RIGHT_EYE_INNER] = { x: headCenterX + 0.015, y: headCenterY - 0.02, z: headZ - 0.02, visibility: 0.98 };
  landmarks[POSE_IDX.RIGHT_EYE] = { x: headCenterX + 0.025, y: headCenterY - 0.02, z: headZ - 0.02, visibility: 0.98 };
  landmarks[POSE_IDX.RIGHT_EYE_OUTER] = { x: headCenterX + 0.035, y: headCenterY - 0.02, z: headZ - 0.02, visibility: 0.98 };
  landmarks[POSE_IDX.LEFT_EAR] = { x: headCenterX - 0.045, y: headCenterY - 0.005, z: headZ, visibility: 0.97 };
  landmarks[POSE_IDX.RIGHT_EAR] = { x: headCenterX + 0.045, y: headCenterY - 0.005, z: headZ, visibility: 0.97 };
  landmarks[POSE_IDX.MOUTH_LEFT] = { x: headCenterX - 0.02, y: headCenterY + 0.025, z: headZ - 0.02, visibility: 0.97 };
  landmarks[POSE_IDX.MOUTH_RIGHT] = { x: headCenterX + 0.02, y: headCenterY + 0.025, z: headZ - 0.02, visibility: 0.97 };

  landmarks[POSE_IDX.LEFT_SHOULDER] = lSh;
  landmarks[POSE_IDX.RIGHT_SHOULDER] = rSh;
  landmarks[POSE_IDX.LEFT_HIP] = { x: 0.43, y: 0.6, z: 0, visibility: 0.97 };
  landmarks[POSE_IDX.RIGHT_HIP] = { x: 0.57, y: 0.6, z: 0, visibility: 0.97 };

  // Compute elbow / wrist / knee trajectories based on preset + progress
  if (preset === 'wall-angels') {
    const abdDeg = 55 + progress * 100; // 55° -> 155°
    const rad = (abdDeg * Math.PI) / 180;
    const armLen = 0.14;
    landmarks[POSE_IDX.LEFT_ELBOW] = {
      x: lSh.x - Math.sin(rad) * armLen,
      y: lSh.y + Math.cos(rad) * armLen,
      z: 0,
      visibility: 0.96,
    };
    landmarks[POSE_IDX.RIGHT_ELBOW] = {
      x: rSh.x + Math.sin(rad) * armLen,
      y: rSh.y + Math.cos(rad) * armLen,
      z: 0,
      visibility: 0.96,
    };
    landmarks[POSE_IDX.LEFT_WRIST] = {
      x: landmarks[POSE_IDX.LEFT_ELBOW].x,
      y: landmarks[POSE_IDX.LEFT_ELBOW].y - 0.12,
      z: 0,
      visibility: 0.95,
    };
    landmarks[POSE_IDX.RIGHT_WRIST] = {
      x: landmarks[POSE_IDX.RIGHT_ELBOW].x,
      y: landmarks[POSE_IDX.RIGHT_ELBOW].y - 0.12,
      z: 0,
      visibility: 0.95,
    };
  } else {
    // Flexion angle 165° -> 75°
    const elbowDeg = 165 - progress * 90;
    const rad = ((180 - elbowDeg) * Math.PI) / 180;
    const lEl = { x: lSh.x, y: lSh.y + 0.13, z: 0, visibility: 0.96 };
    const rEl = { x: rSh.x, y: rSh.y + 0.13, z: 0, visibility: 0.96 };
    landmarks[POSE_IDX.LEFT_ELBOW] = lEl;
    landmarks[POSE_IDX.RIGHT_ELBOW] = rEl;
    landmarks[POSE_IDX.LEFT_WRIST] = {
      x: lEl.x + Math.sin(rad) * 0.13,
      y: lEl.y + Math.cos(rad) * 0.13,
      z: 0,
      visibility: 0.95,
    };
    landmarks[POSE_IDX.RIGHT_WRIST] = {
      x: rEl.x - Math.sin(rad) * 0.13,
      y: rEl.y + Math.cos(rad) * 0.13,
      z: 0,
      visibility: 0.95,
    };
  }

  // Knees & ankles (flexion for squat, extended for upper body)
  const kneeFlex = preset === 'squat' ? progress : 0;
  const kneeDeg = 172 - kneeFlex * 88;
  const kneeRad = ((180 - kneeDeg) * Math.PI) / 180;
  landmarks[POSE_IDX.LEFT_KNEE] = { x: 0.43, y: 0.76, z: -kneeFlex * 0.12, visibility: 0.96 };
  landmarks[POSE_IDX.RIGHT_KNEE] = { x: 0.57, y: 0.76, z: -kneeFlex * 0.12, visibility: 0.96 };
  landmarks[POSE_IDX.LEFT_ANKLE] = {
    x: 0.43,
    y: 0.76 + Math.cos(kneeRad) * 0.16,
    z: landmarks[POSE_IDX.LEFT_KNEE].z + Math.sin(kneeRad) * 0.16,
    visibility: 0.95,
  };
  landmarks[POSE_IDX.RIGHT_ANKLE] = {
    x: 0.57,
    y: 0.76 + Math.cos(kneeRad) * 0.16,
    z: landmarks[POSE_IDX.RIGHT_KNEE].z + Math.sin(kneeRad) * 0.16,
    visibility: 0.95,
  };

  // World landmarks centered on hip midpoint in metric scale (~1.7m height)
  const hipMidX = 0.5;
  const hipMidY = 0.6;
  const worldLandmarks = landmarks.map((lm) => ({
    x: (lm.x - hipMidX) * 1.7,
    y: (lm.y - hipMidY) * 1.7,
    z: lm.z * 1.7,
    visibility: lm.visibility,
  }));

  return { timestampMs: opts.timestampMs, landmarks, worldLandmarks };
}
