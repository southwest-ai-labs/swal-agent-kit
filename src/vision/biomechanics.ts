// @swal/agent-kit/vision — Distance-invariant 3D bone vector & joint angle biomechanics (pure math)
import { POSE_IDX, type BiomechanicsMetrics, type PoseFrame, type PoseLandmark3D } from './types';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

const RAD_TO_DEG = 180 / Math.PI;
const MIN_VISIBILITY = 0.35;

export function vec3Sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function vec3Mid(a: Vec3, b: Vec3): Vec3 {
  return { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5, z: (a.z + b.z) * 0.5 };
}

export function vec3Mag(v: Vec3): number {
  return Math.hypot(v.x, v.y, v.z);
}

export function vec3Dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

/**
 * Angle in degrees (0..180) between two 3D vectors. Invariant to uniform scaling & translation.
 */
export function angleBetween3D(u: Vec3, v: Vec3): number | null {
  const mu = vec3Mag(u);
  const mv = vec3Mag(v);
  if (mu < 1e-6 || mv < 1e-6) return null;
  const cos = Math.max(-1, Math.min(1, vec3Dot(u, v) / (mu * mv)));
  return round1(Math.acos(cos) * RAD_TO_DEG);
}

/**
 * Interior joint angle at vertex B formed by A-B-C in degrees (0..180).
 */
export function computeJointAngleDeg(a: Vec3, b: Vec3, c: Vec3): number | null {
  return angleBetween3D(vec3Sub(a, b), vec3Sub(c, b));
}

/**
 * Deviation in degrees from the vertical "up" axis (MediaPipe Y points downward, so up = (0, -1, 0)).
 */
export function angleFromUpVertical3D(from: Vec3, to: Vec3): number | null {
  return angleBetween3D(vec3Sub(to, from), { x: 0, y: -1, z: 0 });
}

/**
 * Horizontal levelness tilt in degrees between left and right paired landmarks (0 = perfectly level).
 */
export function horizontalTiltDeg(left: Vec3, right: Vec3): number | null {
  const dx = left.x - right.x;
  const dz = left.z - right.z;
  const horiz = Math.hypot(dx, dz);
  if (horiz < 1e-6) return null;
  const dy = Math.abs(left.y - right.y);
  return round1(Math.atan2(dy, horiz) * RAD_TO_DEG);
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function pickLm(list: readonly PoseLandmark3D[], idx: number): PoseLandmark3D | null {
  const lm = list[idx];
  if (!lm) return null;
  if (typeof lm.visibility === 'number' && lm.visibility < MIN_VISIBILITY) return null;
  return lm;
}

function avgNonNull(values: Array<number | null>): number | null {
  const valid = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (valid.length === 0) return null;
  return round1(valid.reduce((acc, v) => acc + v, 0) / valid.length);
}

/**
 * Computes distance-invariant 3D joint angles and alignment metrics from a PoseFrame.
 * Prefers `worldLandmarks` (metric 3D), gracefully falling back to normalized `landmarks`.
 */
export function computeBiomechanicsMetrics(frame: PoseFrame): BiomechanicsMetrics {
  const pts =
    frame.worldLandmarks && frame.worldLandmarks.length >= 29
      ? frame.worldLandmarks
      : frame.landmarks;

  const lEar = pickLm(pts, POSE_IDX.LEFT_EAR);
  const rEar = pickLm(pts, POSE_IDX.RIGHT_EAR);
  const lSh = pickLm(pts, POSE_IDX.LEFT_SHOULDER);
  const rSh = pickLm(pts, POSE_IDX.RIGHT_SHOULDER);
  const lEl = pickLm(pts, POSE_IDX.LEFT_ELBOW);
  const rEl = pickLm(pts, POSE_IDX.RIGHT_ELBOW);
  const lWr = pickLm(pts, POSE_IDX.LEFT_WRIST);
  const rWr = pickLm(pts, POSE_IDX.RIGHT_WRIST);
  const lHip = pickLm(pts, POSE_IDX.LEFT_HIP);
  const rHip = pickLm(pts, POSE_IDX.RIGHT_HIP);
  const lKnee = pickLm(pts, POSE_IDX.LEFT_KNEE);
  const rKnee = pickLm(pts, POSE_IDX.RIGHT_KNEE);
  const lAnk = pickLm(pts, POSE_IDX.LEFT_ANKLE);
  const rAnk = pickLm(pts, POSE_IDX.RIGHT_ANKLE);

  const earRef = lEar && rEar ? vec3Mid(lEar, rEar) : lEar ?? rEar;
  const shoulderRef = lSh && rSh ? vec3Mid(lSh, rSh) : lSh ?? rSh;
  const hipRef = lHip && rHip ? vec3Mid(lHip, rHip) : lHip ?? rHip;

  const cranioCervicalDeg =
    earRef && shoulderRef ? angleFromUpVertical3D(shoulderRef, earRef) : null;
  const shoulderSlopeDeg = lSh && rSh ? horizontalTiltDeg(lSh, rSh) : null;
  const trunkLeanDeg =
    hipRef && shoulderRef ? angleFromUpVertical3D(hipRef, shoulderRef) : null;
  const hipTiltDeg = lHip && rHip ? horizontalTiltDeg(lHip, rHip) : null;

  const leftElbowDeg = lSh && lEl && lWr ? computeJointAngleDeg(lSh, lEl, lWr) : null;
  const rightElbowDeg = rSh && rEl && rWr ? computeJointAngleDeg(rSh, rEl, rWr) : null;
  const leftKneeDeg = lHip && lKnee && lAnk ? computeJointAngleDeg(lHip, lKnee, lAnk) : null;
  const rightKneeDeg = rHip && rKnee && rAnk ? computeJointAngleDeg(rHip, rKnee, rAnk) : null;
  const leftShoulderAbductionDeg = lHip && lSh && lEl ? computeJointAngleDeg(lHip, lSh, lEl) : null;
  const rightShoulderAbductionDeg = rHip && rSh && rEl ? computeJointAngleDeg(rHip, rSh, rEl) : null;

  const keyIndices = [
    POSE_IDX.LEFT_SHOULDER,
    POSE_IDX.RIGHT_SHOULDER,
    POSE_IDX.LEFT_ELBOW,
    POSE_IDX.RIGHT_ELBOW,
    POSE_IDX.LEFT_HIP,
    POSE_IDX.RIGHT_HIP,
  ];
  const visVals = keyIndices.map((idx) => {
    const lm = pts[idx];
    if (!lm) return 0;
    return typeof lm.visibility === 'number' ? lm.visibility : 0.85;
  });
  const confidence = round1(visVals.reduce((a, b) => a + b, 0) / keyIndices.length);

  const motorCues = buildMotorCues({
    cranioCervicalDeg,
    shoulderSlopeDeg,
    trunkLeanDeg,
    leftElbowDeg,
    rightElbowDeg,
  });

  return {
    cranioCervicalDeg,
    shoulderSlopeDeg,
    trunkLeanDeg,
    hipTiltDeg,
    leftElbowDeg,
    rightElbowDeg,
    leftKneeDeg,
    rightKneeDeg,
    leftShoulderAbductionDeg,
    rightShoulderAbductionDeg,
    confidence,
    motorCues,
  };
}

function buildMotorCues(m: {
  cranioCervicalDeg: number | null;
  shoulderSlopeDeg: number | null;
  trunkLeanDeg: number | null;
  leftElbowDeg: number | null;
  rightElbowDeg: number | null;
}): string[] {
  const cues: string[] = [];

  if (m.cranioCervicalDeg !== null) {
    if (m.cranioCervicalDeg >= 20) {
      cues.push(
        `Inclinación cervical marcada (${m.cranioCervicalDeg}°): lleva suavemente las orejas sobre los hombros y alarga la nuca.`,
      );
    } else if (m.cranioCervicalDeg >= 12) {
      cues.push(
        `Cabeza ligeramente adelantada (${m.cranioCervicalDeg}°): prioriza retracción cervical suave y pecho abierto.`,
      );
    } else {
      cues.push(`Alineación cuello-hombros estable (${m.cranioCervicalDeg}°).`);
    }
  }

  if (m.shoulderSlopeDeg !== null) {
    if (m.shoulderSlopeDeg >= 6) {
      cues.push(
        `Desnivel lateral de hombros (${m.shoulderSlopeDeg}°): busca bajar y nivelar ambas escápulas antes de iniciar la tracción.`,
      );
    } else {
      cues.push(`Simetría horizontal de hombros equilibrada (${m.shoulderSlopeDeg}°).`);
    }
  }

  if (m.trunkLeanDeg !== null && m.trunkLeanDeg >= 18) {
    cues.push(`Inclinación de tronco de ${m.trunkLeanDeg}°: activa el abdomen para controlar la línea cadera-costillas.`);
  }

  if (m.leftElbowDeg !== null && m.rightElbowDeg !== null) {
    const diff = Math.abs(m.leftElbowDeg - m.rightElbowDeg);
    if (diff >= 15) {
      cues.push(
        `Asimetría de flexión entre codos (${round1(diff)}° de diferencia): controla la velocidad de subida y bajada.`,
      );
    }
  }

  return cues.slice(0, 4);
}

export function aggregateMetrics(list: readonly BiomechanicsMetrics[]): BiomechanicsMetrics {
  if (list.length === 0) {
    return {
      cranioCervicalDeg: null,
      shoulderSlopeDeg: null,
      trunkLeanDeg: null,
      hipTiltDeg: null,
      leftElbowDeg: null,
      rightElbowDeg: null,
      leftKneeDeg: null,
      rightKneeDeg: null,
      leftShoulderAbductionDeg: null,
      rightShoulderAbductionDeg: null,
      confidence: 0,
      motorCues: [],
    };
  }

  const avg: BiomechanicsMetrics = {
    cranioCervicalDeg: avgNonNull(list.map((x) => x.cranioCervicalDeg)),
    shoulderSlopeDeg: avgNonNull(list.map((x) => x.shoulderSlopeDeg)),
    trunkLeanDeg: avgNonNull(list.map((x) => x.trunkLeanDeg)),
    hipTiltDeg: avgNonNull(list.map((x) => x.hipTiltDeg)),
    leftElbowDeg: avgNonNull(list.map((x) => x.leftElbowDeg)),
    rightElbowDeg: avgNonNull(list.map((x) => x.rightElbowDeg)),
    leftKneeDeg: avgNonNull(list.map((x) => x.leftKneeDeg)),
    rightKneeDeg: avgNonNull(list.map((x) => x.rightKneeDeg)),
    leftShoulderAbductionDeg: avgNonNull(list.map((x) => x.leftShoulderAbductionDeg)),
    rightShoulderAbductionDeg: avgNonNull(list.map((x) => x.rightShoulderAbductionDeg)),
    confidence: avgNonNull(list.map((x) => x.confidence)) ?? 0,
    motorCues: [],
  };
  avg.motorCues = buildMotorCues(avg);
  return avg;
}
