import { describe, expect, it } from 'vitest';
import {
  GpuLeaseManager,
  MediaPipePoseDetector,
  aggregateMetrics,
  buildSyntheticPoseFrame,
  computeBiomechanicsMetrics,
  computeFaceBlurBox,
  computeJointAngleDeg,
  horizontalTiltDeg,
  renderSkeletonSvg,
  DynamicKeyframeMachine,
  StaticPostureGuide,
  FACE_LANDMARK_INDICES,
  POSE_IDX,
} from '../src/index';

describe('3D biomechanics math & distance invariance', () => {
  it('computes exact joint angles invariant to uniform scale and translation', () => {
    const a = { x: 0, y: 1, z: 0 };
    const b = { x: 0, y: 0, z: 0 };
    const c = { x: 1, y: 0, z: 0 };
    expect(computeJointAngleDeg(a, b, c)).toBe(90);
    expect(computeJointAngleDeg({ x: 0, y: 1, z: 0 }, b, { x: 0, y: -1, z: 0 })).toBe(180);

    const scaleTranslate = (p: { x: number; y: number; z: number }) => ({
      x: p.x * 3.5 + 12,
      y: p.y * 3.5 - 5,
      z: p.z * 3.5 + 8,
    });
    expect(computeJointAngleDeg(scaleTranslate(a), scaleTranslate(b), scaleTranslate(c))).toBe(90);
    expect(horizontalTiltDeg({ x: -1, y: 0, z: 0 }, { x: 1, y: 0, z: 0 })).toBe(0);
  });

  it('extracts alignment metrics and non-medical motor cues from synthetic 3D poses', () => {
    const aligned = buildSyntheticPoseFrame({ timestampMs: 100, forwardHeadDeg: 5, shoulderTiltDeg: 1 });
    const mAligned = computeBiomechanicsMetrics(aligned);
    expect(mAligned.cranioCervicalDeg).toBeLessThan(10);
    expect(mAligned.shoulderSlopeDeg).toBeLessThan(3);

    const forwardHead = buildSyntheticPoseFrame({
      timestampMs: 200,
      forwardHeadDeg: 24,
      shoulderTiltDeg: 8,
    });
    const mForward = computeBiomechanicsMetrics(forwardHead);
    expect(mForward.cranioCervicalDeg).toBeGreaterThanOrEqual(20);
    expect(mForward.shoulderSlopeDeg).toBeGreaterThanOrEqual(6);
    expect(mForward.motorCues.some((c) => c.toLowerCase().includes('cervical'))).toBe(true);
    expect(mForward.motorCues.join(' ').toLowerCase()).not.toMatch(
      /diagn[oó]stico|hernia|medicaci[oó]n|receta/,
    );

    const agg = aggregateMetrics([mAligned, mForward]);
    expect(agg.confidence).toBeGreaterThan(0.8);
  });
});

describe('DynamicKeyframeMachine & StaticPostureGuide', () => {
  it('captures exactly 4 ordered keyframes for a flexion-peak pull-up without duplicates', () => {
    const machine = new DynamicKeyframeMachine('pull-up', { emaAlpha: 0.9 });
    const trajectory = [0.0, 0.15, 0.45, 0.65, 0.85, 1.0, 0.85, 0.55, 0.25, 0.05, 0.0];
    const captured: string[] = [];

    trajectory.forEach((progress, idx) => {
      const frame = buildSyntheticPoseFrame({ timestampMs: idx * 100, preset: 'pull-up', progress });
      const trigger = machine.push(frame, computeBiomechanicsMetrics(frame));
      if (trigger) captured.push(trigger.phase);
    });

    expect(captured).toEqual(['start', 'eccentric', 'inflection', 'lockout']);
    expect(machine.isComplete).toBe(true);
    expect(machine.capturedCount).toBe(4);
    expect(machine.push(buildSyntheticPoseFrame({ timestampMs: 9999 }), computeBiomechanicsMetrics(buildSyntheticPoseFrame({ timestampMs: 9999 })))).toBeNull();
  });

  it('captures 4 keyframes for elevation-peak wall angels', () => {
    const machine = new DynamicKeyframeMachine('wall-angels', { emaAlpha: 0.9 });
    const trajectory = [0.0, 0.3, 0.6, 0.95, 1.0, 0.8, 0.4, 0.1];
    const captured: string[] = [];

    trajectory.forEach((progress, idx) => {
      const frame = buildSyntheticPoseFrame({
        timestampMs: idx * 100,
        preset: 'wall-angels',
        progress,
      });
      const trigger = machine.push(frame, computeBiomechanicsMetrics(frame));
      if (trigger) captured.push(trigger.phase);
    });

    expect(captured).toEqual(['start', 'eccentric', 'inflection', 'lockout']);
  });

  it('guides static posture views with voice countdown prompts', () => {
    const guide = new StaticPostureGuide();
    expect(guide.totalSteps).toBe(3);
    expect(guide.getCountdownCue(3)).toContain('de frente');
    expect(guide.advance()).toBe('front');
    expect(guide.getCountdownCue(2)).toBe('Dos.');
    expect(guide.advance()).toBe('profile-right');
    expect(guide.advance()).toBe('back');
    expect(guide.isComplete).toBe(true);
  });
});

describe('local privacy helpers & MediaPipe GPU lease coordination', () => {
  it('covers all face landmarks within clamped bounds and renders an anonymous SVG skeleton', () => {
    const frame = buildSyntheticPoseFrame({ timestampMs: 100, forwardHeadDeg: 18 });
    const width = 640;
    const height = 480;
    const box = computeFaceBlurBox(frame.landmarks, width, height);
    expect(box).not.toBeNull();
    if (!box) throw new Error('expected face box');

    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(box.y + box.height).toBeLessThanOrEqual(height);

    for (const idx of FACE_LANDMARK_INDICES) {
      const lm = frame.landmarks[idx];
      const px = lm.x * width;
      const py = lm.y * height;
      expect(px).toBeGreaterThanOrEqual(box.x);
      expect(px).toBeLessThanOrEqual(box.x + box.width);
      expect(py).toBeGreaterThanOrEqual(box.y);
      expect(py).toBeLessThanOrEqual(box.y + box.height);
    }

    const svg = renderSkeletonSvg(frame.landmarks, computeBiomechanicsMetrics(frame), {
      label: 'Vista Frontal',
    });
    expect(svg).toContain('<svg');
    expect(svg).toContain('Cuello');
    expect(svg).not.toContain('data:image');
  });

  it('unloads WebLLM when MediaPipe acquires the GPU lease and releases on dispose', async () => {
    const lease = new GpuLeaseManager();
    const events: string[] = [];
    lease.register('webllm', () => {
      events.push('webllm-unloaded');
    });
    await lease.acquire('webllm');

    let closed = 0;
    const detector = new MediaPipePoseDetector({
      gpuLease: lease,
      moduleLoader: async () => ({
        FilesetResolver: { forVisionTasks: async () => ({}) },
        PoseLandmarker: {
          createFromOptions: async () => ({
            detectForVideo: () => ({
              landmarks: [buildSyntheticPoseFrame({ timestampMs: 10 }).landmarks],
              worldLandmarks: [buildSyntheticPoseFrame({ timestampMs: 10 }).worldLandmarks!],
            }),
            close: () => {
              closed += 1;
            },
          }),
        },
      }),
    });

    await detector.init();
    expect(events).toEqual(['webllm-unloaded']);
    expect(lease.getActiveHolder()).toBe('mediapipe');

    const detected = detector.detectVideoFrame({} as HTMLVideoElement, 100);
    expect(detected?.landmarks[POSE_IDX.LEFT_SHOULDER]).toBeDefined();

    await detector.dispose();
    expect(closed).toBe(1);
    expect(lease.getActiveHolder()).toBeNull();
  });
});
