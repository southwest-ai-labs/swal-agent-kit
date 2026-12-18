// @swal/agent-kit/vision — Local-only face blur on <canvas> & pure SVG skeleton renderer (ADR-006)
import {
  FACE_LANDMARK_INDICES,
  POSE_IDX,
  SKELETON_EDGES,
  type BiomechanicsMetrics,
  type FaceBlurBox,
  type PoseLandmark3D,
} from './types';

/**
 * Computes an inflated bounding box covering MediaPipe face landmarks (0..10)
 * in pixel coordinates, clamped cleanly within [0..width, 0..height].
 */
export function computeFaceBlurBox(
  landmarks2D: readonly PoseLandmark3D[],
  frameWidth: number,
  frameHeight: number,
): FaceBlurBox | null {
  const facePoints = FACE_LANDMARK_INDICES.map((i) => landmarks2D[i]).filter(
    (lm): lm is PoseLandmark3D =>
      Boolean(lm) && Number.isFinite(lm.x) && Number.isFinite(lm.y),
  );

  if (facePoints.length === 0 || frameWidth <= 0 || frameHeight <= 0) {
    return null;
  }

  let minX = 1;
  let maxX = 0;
  let minY = 1;
  let maxY = 0;
  for (const pt of facePoints) {
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }

  const rawW = Math.max(0.06, maxX - minX);
  const rawH = Math.max(0.08, maxY - minY);

  // Generous padding to cover forehead, chin, hair contour and profile jaw
  const padX = rawW * 0.65;
  const padTop = rawH * 1.15;
  const padBottom = rawH * 0.75;

  const x0 = Math.max(0, Math.floor((minX - padX) * frameWidth));
  const y0 = Math.max(0, Math.floor((minY - padTop) * frameHeight));
  const x1 = Math.min(frameWidth, Math.ceil((maxX + padX) * frameWidth));
  const y1 = Math.min(frameHeight, Math.ceil((maxY + padBottom) * frameHeight));

  const width = Math.max(1, x1 - x0);
  const height = Math.max(1, y1 - y0);

  return { x: x0, y: y0, width, height };
}

/**
 * Generates a pure standalone SVG skeleton with angle badges (Nivel 0: 0 camera pixels exported).
 */
export function renderSkeletonSvg(
  landmarks2D: readonly PoseLandmark3D[],
  metrics: BiomechanicsMetrics,
  opts: { width?: number; height?: number; label?: string } = {},
): string {
  const w = opts.width ?? 320;
  const h = opts.height ?? 420;

  const lines: string[] = [];
  for (const [aIdx, bIdx] of SKELETON_EDGES) {
    const a = landmarks2D[aIdx];
    const b = landmarks2D[bIdx];
    if (!a || !b) continue;
    const x1 = (a.x * w).toFixed(1);
    const y1 = (a.y * h).toFixed(1);
    const x2 = (b.x * w).toFixed(1);
    const y2 = (b.y * h).toFixed(1);
    lines.push(
      `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#1c1917" stroke-width="3" stroke-linecap="round" />`,
    );
  }

  const dots: string[] = [];
  const keyJoints = [
    POSE_IDX.LEFT_EAR,
    POSE_IDX.RIGHT_EAR,
    POSE_IDX.LEFT_SHOULDER,
    POSE_IDX.RIGHT_SHOULDER,
    POSE_IDX.LEFT_ELBOW,
    POSE_IDX.RIGHT_ELBOW,
    POSE_IDX.LEFT_WRIST,
    POSE_IDX.RIGHT_WRIST,
    POSE_IDX.LEFT_HIP,
    POSE_IDX.RIGHT_HIP,
    POSE_IDX.LEFT_KNEE,
    POSE_IDX.RIGHT_KNEE,
    POSE_IDX.LEFT_ANKLE,
    POSE_IDX.RIGHT_ANKLE,
  ];
  for (const idx of keyJoints) {
    const pt = landmarks2D[idx];
    if (!pt) continue;
    dots.push(
      `<circle cx="${(pt.x * w).toFixed(1)}" cy="${(pt.y * h).toFixed(1)}" r="4.5" fill="#d97706" stroke="#faf8f5" stroke-width="1.5" />`,
    );
  }

  // Anonymized head silhouette circle (never real pixels)
  const nose = landmarks2D[POSE_IDX.NOSE];
  const headCircle = nose
    ? `<circle cx="${(nose.x * w).toFixed(1)}" cy="${(nose.y * h).toFixed(1)}" r="16" fill="#e7e5e4" stroke="#57534e" stroke-width="2" />`
    : '';

  const summaryBits: string[] = [];
  if (metrics.cranioCervicalDeg !== null) summaryBits.push(`Cuello ${metrics.cranioCervicalDeg}°`);
  if (metrics.shoulderSlopeDeg !== null) summaryBits.push(`Hombros ${metrics.shoulderSlopeDeg}°`);
  if (metrics.trunkLeanDeg !== null) summaryBits.push(`Tronco ${metrics.trunkLeanDeg}°`);
  const footer = escapeXml(summaryBits.join(' · ') || 'Esqueleto 3D anónimo');
  const title = escapeXml(opts.label ?? 'Solo métricas + SVG');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${title}">`,
    `<rect width="${w}" height="${h}" rx="12" fill="#f7f5f0" />`,
    `<line x1="${(w * 0.5).toFixed(1)}" y1="16" x2="${(w * 0.5).toFixed(1)}" y2="${h - 44}" stroke="#d6d3cd" stroke-dasharray="4 4" stroke-width="1" />`,
    ...lines,
    headCircle,
    ...dots,
    `<rect x="10" y="${h - 36}" width="${w - 20}" height="26" rx="6" fill="#1c1917" fill-opacity="0.88" />`,
    `<text x="${(w * 0.5).toFixed(1)}" y="${h - 19}" text-anchor="middle" fill="#faf8f5" font-family="monospace" font-size="11">${footer}</text>`,
    `</svg>`,
  ].join('');
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Renders both Nivel 1 (face-blurred) and Nivel 2 (full-overlay) local snapshots from a video/canvas source.
 * Uses downscale/upscale pixelation mosaic on the face box so privacy works identically across all mobile browsers.
 */
export function renderLocalFrameSnapshots(
  source: CanvasImageSource,
  landmarks2D: readonly PoseLandmark3D[],
  metrics: BiomechanicsMetrics,
  opts: { width: number; height: number; quality?: number },
): { blurredDataUrl: string; fullOverlayDataUrl: string } {
  const { width, height } = opts;
  const quality = opts.quality ?? 0.82;

  const drawSkeletonOverlay = (ctx: CanvasRenderingContext2D) => {
    ctx.save();
    ctx.strokeStyle = 'rgba(245, 158, 11, 0.9)';
    ctx.lineWidth = Math.max(2, width / 180);
    ctx.lineCap = 'round';
    for (const [aIdx, bIdx] of SKELETON_EDGES) {
      const a = landmarks2D[aIdx];
      const b = landmarks2D[bIdx];
      if (!a || !b) continue;
      ctx.beginPath();
      ctx.moveTo(a.x * width, a.y * height);
      ctx.lineTo(b.x * width, b.y * height);
      ctx.stroke();
    }
    const label = [
      metrics.cranioCervicalDeg !== null ? `Cuello ${metrics.cranioCervicalDeg}°` : null,
      metrics.shoulderSlopeDeg !== null ? `Hombros ${metrics.shoulderSlopeDeg}°` : null,
      metrics.trunkLeanDeg !== null ? `Tronco ${metrics.trunkLeanDeg}°` : null,
    ]
      .filter(Boolean)
      .join(' | ');
    if (label) {
      ctx.fillStyle = 'rgba(28, 25, 23, 0.78)';
      ctx.fillRect(8, height - 34, width - 16, 26);
      ctx.fillStyle = '#faf8f5';
      ctx.font = '600 12px monospace';
      ctx.fillText(label, 16, height - 17);
    }
    ctx.restore();
  };

  // Full overlay snapshot (Nivel 2)
  const fullCanvas = document.createElement('canvas');
  fullCanvas.width = width;
  fullCanvas.height = height;
  const fullCtx = fullCanvas.getContext('2d');
  if (!fullCtx) {
    throw new Error('CANVAS_2D_UNAVAILABLE');
  }
  fullCtx.drawImage(source, 0, 0, width, height);
  drawSkeletonOverlay(fullCtx);
  const fullOverlayDataUrl = fullCanvas.toDataURL('image/jpeg', quality);

  // Face-blurred snapshot (Nivel 1)
  const blurCanvas = document.createElement('canvas');
  blurCanvas.width = width;
  blurCanvas.height = height;
  const blurCtx = blurCanvas.getContext('2d');
  if (!blurCtx) {
    throw new Error('CANVAS_2D_UNAVAILABLE');
  }
  blurCtx.drawImage(source, 0, 0, width, height);

  const faceBox = computeFaceBlurBox(landmarks2D, width, height);
  if (faceBox) {
    // Mosaic pixelation fallback (guaranteed irreversible blur even without CSS filter support)
    const mosaicW = Math.max(4, Math.round(faceBox.width / 14));
    const mosaicH = Math.max(4, Math.round(faceBox.height / 14));
    const tiny = document.createElement('canvas');
    tiny.width = mosaicW;
    tiny.height = mosaicH;
    const tinyCtx = tiny.getContext('2d');
    if (tinyCtx) {
      tinyCtx.drawImage(
        blurCanvas,
        faceBox.x,
        faceBox.y,
        faceBox.width,
        faceBox.height,
        0,
        0,
        mosaicW,
        mosaicH,
      );
      blurCtx.save();
      blurCtx.imageSmoothingEnabled = false;
      blurCtx.drawImage(
        tiny,
        0,
        0,
        mosaicW,
        mosaicH,
        faceBox.x,
        faceBox.y,
        faceBox.width,
        faceBox.height,
      );
      blurCtx.fillStyle = 'rgba(28, 25, 23, 0.22)';
      blurCtx.fillRect(faceBox.x, faceBox.y, faceBox.width, faceBox.height);
      blurCtx.restore();
    }
  }

  drawSkeletonOverlay(blurCtx);
  const blurredDataUrl = blurCanvas.toDataURL('image/jpeg', quality);

  return { blurredDataUrl, fullOverlayDataUrl };
}
