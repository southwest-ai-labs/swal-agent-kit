// @swal/agent-kit/vision — 1-Click Technical Collage Exporter (PNG Canvas + Pure SVG + Technical Prompt)
import type { CaptureSessionPackage, PrivacyLevel } from './types';
import { formatMetricsSummaryLines, selectKeyframeImageForPrivacy } from './vision-coach';

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function privacyLabel(level: PrivacyLevel): string {
  switch (level) {
    case 'metrics-svg-only':
      return 'Nivel 0 · Solo Esqueleto SVG (0 píxeles reales)';
    case 'face-blurred':
      return 'Nivel 1 · Rostro Difuminado Localmente';
    case 'full-overlay':
      return 'Nivel 2 · Imagen Completa + Ángulos';
  }
}

/**
 * Generates a self-contained technical prompt + 3D angles table to paste alongside the PNG collage
 * in any external LLM (Gemini, Claude, ChatGPT, Xavier) when training without a BYOK subscription.
 */
export function buildExternalVisionPrompt(session: CaptureSessionPackage): string {
  const modeLabel =
    session.mode === 'static-posture'
      ? 'Evaluación postural estática'
      : `Análisis técnico de movimiento (${session.movementPreset ?? 'ejercicio'})`;

  return [
    `Adjunto un collage técnico generado localmente (${modeLabel}, ${session.keyframes.length} keyframes, ${privacyLabel(session.privacyLevel)}).`,
    '',
    'Métricas 3D calculadas en el dispositivo (invariantes a distancia de cámara):',
    ...formatMetricsSummaryLines(session.aggregateMetrics),
    '',
    'Detalle por fotograma:',
    ...session.keyframes.map(
      (kf, i) =>
        `${i + 1}. ${kf.label} -> Cuello: ${kf.metrics.cranioCervicalDeg ?? '—'}° | Hombros: ${kf.metrics.shoulderSlopeDeg ?? '—'}° | Tronco: ${kf.metrics.trunkLeanDeg ?? '—'}° | Codos: ${kf.metrics.leftElbowDeg ?? '—'}°/${kf.metrics.rightElbowDeg ?? '—'}°`,
    ),
    '',
    'Por favor dame:',
    '1. 3 observaciones técnico-motoras concretas (alineación, simetría, rango, tempo — sin diagnósticos médicos).',
    '2. 2–3 señales prácticas que pueda aplicar en mi próxima sesión.',
    '3. Si aplica, una rutina correctiva en JSON compatible con el contrato de mi app.',
  ].join('\n');
}

/**
 * Renders a standalone technical collage as pure SVG (works in headless tests & browser without canvas).
 * Respects privacyLevel: Nivel 0 embeds only SVG skeletons; Nivel 1/2 embeds the corresponding local data URLs.
 */
export function renderTechnicalCollageSvg(session: CaptureSessionPackage): string {
  const frames = session.keyframes.slice(0, 4);
  const cols = frames.length <= 3 ? Math.max(1, frames.length) : 2;
  const rows = Math.ceil(Math.max(1, frames.length) / cols);
  const cellW = 320;
  const cellH = 420;
  const pad = 16;
  const headerH = 68;
  const footerH = 128;

  const totalW = cols * cellW + (cols + 1) * pad;
  const totalH = headerH + rows * (cellH + pad) + footerH + pad;

  const title =
    session.mode === 'static-posture'
      ? 'Collage Técnico · Postura Estática 3D'
      : `Collage Técnico · ${session.movementPreset ?? 'Movimiento 3D'}`;

  const cellNodes = frames.map((kf, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x = pad + col * (cellW + pad);
    const y = headerH + row * (cellH + pad);
    const imgUrl = selectKeyframeImageForPrivacy(kf, session.privacyLevel);

    const visual = imgUrl
      ? `<image href="${imgUrl}" x="${x}" y="${y}" width="${cellW}" height="${cellH - 36}" preserveAspectRatio="xMidYMid slice" />`
      : `<g transform="translate(${x}, ${y}) scale(1, ${((cellH - 36) / 420).toFixed(3)})">${kf.svgSkeleton}</g>`;

    const cap = `${kf.label} · Cuello ${kf.metrics.cranioCervicalDeg ?? '—'}° · Hombros ${kf.metrics.shoulderSlopeDeg ?? '—'}°`;

    return [
      `<g>`,
      `<rect x="${x}" y="${y}" width="${cellW}" height="${cellH}" rx="10" fill="#ffffff" stroke="#d6d3cd" />`,
      visual,
      `<rect x="${x}" y="${y + cellH - 36}" width="${cellW}" height="36" fill="#1c1917" />`,
      `<text x="${x + 12}" y="${y + cellH - 14}" fill="#faf8f5" font-family="monospace" font-size="12">${escapeXml(cap)}</text>`,
      `</g>`,
    ].join('');
  });

  const footerY = headerH + rows * (cellH + pad);
  const metricsLines = formatMetricsSummaryLines(session.aggregateMetrics).slice(0, 5);
  const metricTextNodes = metricsLines.map(
    (line, idx) =>
      `<text x="${pad + 14}" y="${footerY + 34 + idx * 18}" fill="#1c1917" font-family="monospace" font-size="12">${escapeXml(line)}</text>`,
  );

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}">`,
    `<rect width="${totalW}" height="${totalH}" fill="#f7f5f0" />`,
    `<text x="${pad}" y="30" fill="#1c1917" font-family="sans-serif" font-size="18" font-weight="700">${escapeXml(title)}</text>`,
    `<text x="${pad}" y="52" fill="#57534e" font-family="monospace" font-size="12">${escapeXml(privacyLabel(session.privacyLevel))} · ${escapeXml(session.createdAt.slice(0, 16).replace('T', ' '))}</text>`,
    ...cellNodes,
    `<rect x="${pad}" y="${footerY}" width="${totalW - pad * 2}" height="${footerH}" rx="10" fill="#ffffff" stroke="#d6d3cd" />`,
    `<text x="${pad + 14}" y="${footerY + 18}" fill="#57534e" font-family="sans-serif" font-size="12" font-weight="700">MÉTRICAS 3D AGREGADAS (NO MÉDICO · SOLO TÉCNICA MOTORA)</text>`,
    ...metricTextNodes,
    `</svg>`,
  ].join('');
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('COLLAGE_IMAGE_LOAD_FAILED'));
    img.src = src;
  });
}

/**
 * Browser-only 1-click PNG technical collage generator using HTML5 <canvas>.
 * Rasterizes either the SVG skeleton (Nivel 0) or blurred/full local snapshots (Nivel 1/2) into one crisp PNG.
 */
export async function renderTechnicalCollagePng(
  session: CaptureSessionPackage,
): Promise<{ dataUrl: string; blob: Blob }> {
  const frames = session.keyframes.slice(0, 4);
  const cols = frames.length <= 3 ? Math.max(1, frames.length) : 2;
  const rows = Math.ceil(Math.max(1, frames.length) / cols);
  const cellW = 320;
  const cellH = 420;
  const pad = 16;
  const headerH = 68;
  const footerH = 132;

  const totalW = cols * cellW + (cols + 1) * pad;
  const totalH = headerH + rows * (cellH + pad) + footerH + pad;

  const canvas = document.createElement('canvas');
  canvas.width = totalW;
  canvas.height = totalH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('CANVAS_2D_UNAVAILABLE');

  // Background
  ctx.fillStyle = '#f7f5f0';
  ctx.fillRect(0, 0, totalW, totalH);

  // Header
  ctx.fillStyle = '#1c1917';
  ctx.font = '700 18px sans-serif';
  const title =
    session.mode === 'static-posture'
      ? 'Collage Técnico · Postura Estática 3D'
      : `Collage Técnico · ${session.movementPreset ?? 'Movimiento 3D'}`;
  ctx.fillText(title, pad, 30);

  ctx.fillStyle = '#57534e';
  ctx.font = '500 12px monospace';
  ctx.fillText(
    `${privacyLabel(session.privacyLevel)} · ${session.createdAt.slice(0, 16).replace('T', ' ')}`,
    pad,
    50,
  );

  // Keyframe cells
  for (let idx = 0; idx < frames.length; idx += 1) {
    const kf = frames[idx];
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x = pad + col * (cellW + pad);
    const y = headerH + row * (cellH + pad);

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(x, y, cellW, cellH);
    ctx.strokeStyle = '#d6d3cd';
    ctx.strokeRect(x, y, cellW, cellH);

    const imgUrl = selectKeyframeImageForPrivacy(kf, session.privacyLevel);
    const src =
      imgUrl ??
      `data:image/svg+xml;charset=utf-8,${encodeURIComponent(kf.svgSkeleton)}`;
    try {
      const img = await loadImage(src);
      ctx.drawImage(img, x, y, cellW, cellH - 36);
    } catch {
      ctx.fillStyle = '#e7e5e4';
      ctx.fillRect(x, y, cellW, cellH - 36);
    }

    ctx.fillStyle = '#1c1917';
    ctx.fillRect(x, y + cellH - 36, cellW, 36);
    ctx.fillStyle = '#faf8f5';
    ctx.font = '600 12px monospace';
    ctx.fillText(
      `${kf.label} · Cuello ${kf.metrics.cranioCervicalDeg ?? '—'}°`,
      x + 10,
      y + cellH - 14,
    );
  }

  // Footer metrics table
  const footerY = headerH + rows * (cellH + pad);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(pad, footerY, totalW - pad * 2, footerH);
  ctx.strokeStyle = '#d6d3cd';
  ctx.strokeRect(pad, footerY, totalW - pad * 2, footerH);

  ctx.fillStyle = '#57534e';
  ctx.font = '700 12px sans-serif';
  ctx.fillText('MÉTRICAS 3D AGREGADAS (USO TÉCNICO MOTOR · NO MÉDICO)', pad + 14, footerY + 22);

  ctx.fillStyle = '#1c1917';
  ctx.font = '500 12px monospace';
  const lines = formatMetricsSummaryLines(session.aggregateMetrics).slice(0, 5);
  lines.forEach((line, i) => {
    ctx.fillText(line, pad + 14, footerY + 42 + i * 17);
  });

  const dataUrl = canvas.toDataURL('image/png');
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG_BLOB_FAILED'))), 'image/png');
  });

  return { dataUrl, blob };
}
