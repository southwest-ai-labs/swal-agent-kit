// @swal/agent-kit/vision — Privacy-enforced Vision LLM coach pipeline & deterministic offline fallback (ADR-006)
import type { ByokProviderPort, ChatContentPart, ChatMessage } from '../runtime/providers/types';
import { assertSafeJsonTree, isPlainObject } from '../safety';
import type {
  BiomechanicsMetrics,
  CaptureSessionPackage,
  CapturedKeyframe,
  PrivacyLevel,
} from './types';

export interface VisionCoachAnalysis {
  source: 'vision-llm' | 'offline-3d-rules';
  privacyLevelUsed: PrivacyLevel;
  imagesSent: number;
  summary: string;
  observations: string[];
  recommendedFocus: string[];
  /** Optional raw structured plan object proposed by the Vision LLM (validated downstream by domain adapter) */
  suggestedPlan?: unknown;
  warnings: string[];
  generatedAt: string;
}

export function buildVisionCoachSystemPrompt(): string {
  return [
    'Eres un coach técnico de movimiento, calistenia y ergonomía postural.',
    'LÍMITES ESTRICTOS:',
    '1. NUNCA emitas diagnósticos médicos, nombres de patologías, tratamientos ni prescripciones clínicas.',
    '2. Enfócate exclusivamente en técnica motora observable: alineación cabeza-hombros, simetría escapular, control de tronco, rango articular y tempo.',
    '3. Responde SIEMPRE en JSON válido con exactamente esta estructura:',
    '{"summary":"resumen técnico de 1-2 frases en español","observations":["observación 1","observación 2"],"recommendedFocus":["foco práctico 1","foco práctico 2"]}',
    '4. Opcionalmente puedes añadir "suggestedPlan" SOLO si el usuario solicitó un plan estructurado compatible con su app.',
  ].join('\n');
}

export function formatMetricsSummaryLines(metrics: BiomechanicsMetrics): string[] {
  const lines: string[] = [];
  if (metrics.cranioCervicalDeg !== null) {
    lines.push(`- Inclinación cráneo-cervical (oreja-hombro vs vertical): ${metrics.cranioCervicalDeg}°`);
  }
  if (metrics.shoulderSlopeDeg !== null) {
    lines.push(`- Desnivel horizontal de hombros: ${metrics.shoulderSlopeDeg}°`);
  }
  if (metrics.trunkLeanDeg !== null) {
    lines.push(`- Inclinación de tronco vs vertical: ${metrics.trunkLeanDeg}°`);
  }
  if (metrics.hipTiltDeg !== null) {
    lines.push(`- Desnivel de cadera: ${metrics.hipTiltDeg}°`);
  }
  if (metrics.leftElbowDeg !== null || metrics.rightElbowDeg !== null) {
    lines.push(
      `- Ángulo de codos (izq / der): ${metrics.leftElbowDeg ?? '—'}° / ${metrics.rightElbowDeg ?? '—'}°`,
    );
  }
  if (metrics.leftKneeDeg !== null || metrics.rightKneeDeg !== null) {
    lines.push(
      `- Ángulo de rodillas (izq / der): ${metrics.leftKneeDeg ?? '—'}° / ${metrics.rightKneeDeg ?? '—'}°`,
    );
  }
  lines.push(`- Confianza promedio landmarks 3D: ${Math.round(metrics.confidence * 100)}%`);
  return lines;
}

/**
 * Selects the exact image data URL permitted by `privacyLevel`.
 * Nivel 0 ('metrics-svg-only') ALWAYS returns null so 0 camera pixels ever leave the device.
 */
export function selectKeyframeImageForPrivacy(
  kf: CapturedKeyframe,
  privacyLevel: PrivacyLevel,
): string | null {
  if (privacyLevel === 'metrics-svg-only') return null;
  if (privacyLevel === 'face-blurred') {
    return kf.blurredDataUrl ?? null;
  }
  return kf.fullOverlayDataUrl ?? kf.blurredDataUrl ?? null;
}

/**
 * Builds multimodal OpenAI-compatible ChatMessages strictly honoring the user's privacy tier.
 */
export function buildVisionCoachMessages(
  session: CaptureSessionPackage,
  opts: { extraUserPrompt?: string; maxImages?: number } = {},
): { messages: ChatMessage[]; imagesSent: number } {
  const maxImages = opts.maxImages ?? 4;
  const headerLines = [
    `Modo de captura: ${session.mode === 'static-posture' ? 'Postura estática' : `Movimiento dinámico (${session.movementPreset ?? 'general'})`}`,
    `Nivel de privacidad elegido por el usuario: ${session.privacyLevel}`,
    `Keyframes analizados: ${session.keyframes.length}`,
    '',
    'Métricas 3D agregadas (invariantes a distancia):',
    ...formatMetricsSummaryLines(session.aggregateMetrics),
  ];

  if (session.aggregateMetrics.motorCues.length > 0) {
    headerLines.push('', 'Señales motoras detectadas localmente:', ...session.aggregateMetrics.motorCues.map((c) => `- ${c}`));
  }

  headerLines.push(
    '',
    'Detalle por keyframe:',
    ...session.keyframes.map(
      (kf, idx) =>
        `${idx + 1}. ${kf.label}: cuello=${kf.metrics.cranioCervicalDeg ?? '—'}°, hombros=${kf.metrics.shoulderSlopeDeg ?? '—'}°, tronco=${kf.metrics.trunkLeanDeg ?? '—'}°, codos=${kf.metrics.leftElbowDeg ?? '—'}°/${kf.metrics.rightElbowDeg ?? '—'}°`,
    ),
  );

  if (opts.extraUserPrompt && opts.extraUserPrompt.trim()) {
    headerLines.push('', `Nota adicional del usuario: ${opts.extraUserPrompt.trim()}`);
  }

  const textBody = headerLines.join('\n');

  // Nivel 0: strictly text-only payload, 0 image_url parts
  if (session.privacyLevel === 'metrics-svg-only') {
    return {
      imagesSent: 0,
      messages: [
        { role: 'system', content: buildVisionCoachSystemPrompt() },
        { role: 'user', content: textBody },
      ],
    };
  }

  const parts: ChatContentPart[] = [{ type: 'text', text: textBody }];
  let imagesSent = 0;

  for (const kf of session.keyframes.slice(0, maxImages)) {
    const dataUrl = selectKeyframeImageForPrivacy(kf, session.privacyLevel);
    if (dataUrl) {
      parts.push({
        type: 'image_url',
        image_url: { url: dataUrl, detail: 'low' },
      });
      imagesSent += 1;
    }
  }

  return {
    imagesSent,
    messages: [
      { role: 'system', content: buildVisionCoachSystemPrompt() },
      { role: 'user', content: imagesSent > 0 ? parts : textBody },
    ],
  };
}

function unwrapJsonBlock(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i);
  if (fenced) return fenced[1].trim();
  const first = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (first !== -1 && last > first) {
    return trimmed.slice(first, last + 1);
  }
  return trimmed;
}

export function parseVisionCoachResponse(
  rawText: string,
  privacyLevel: PrivacyLevel,
  imagesSent: number,
  now = new Date().toISOString(),
): { ok: true; value: VisionCoachAnalysis } | { ok: false; reason: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(unwrapJsonBlock(rawText));
  } catch {
    return { ok: false, reason: 'INVALID_JSON_FROM_VISION_MODEL' };
  }

  const safetyIssues = assertSafeJsonTree(parsed);
  if (safetyIssues.length > 0) {
    return {
      ok: false,
      reason: `SAFETY_REJECTED: ${safetyIssues.map((i) => i.code).join(', ')}`,
    };
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, reason: 'EXPECTED_JSON_OBJECT' };
  }

  const summary =
    typeof parsed.summary === 'string' && parsed.summary.trim().length > 0
      ? parsed.summary.trim()
      : 'Análisis técnico completado.';

  const observations = Array.isArray(parsed.observations)
    ? parsed.observations.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 6)
    : [];

  const recommendedFocus = Array.isArray(parsed.recommendedFocus)
    ? parsed.recommendedFocus.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 5)
    : [];

  return {
    ok: true,
    value: {
      source: 'vision-llm',
      privacyLevelUsed: privacyLevel,
      imagesSent,
      summary,
      observations,
      recommendedFocus,
      suggestedPlan: parsed.suggestedPlan,
      warnings: [],
      generatedAt: now,
    },
  };
}

/**
 * Deterministic 100% offline fallback coach report generated purely from local 3D biomechanics.
 */
export function buildOfflineVisionCoachReport(
  session: CaptureSessionPackage,
  now = new Date().toISOString(),
  warnings: string[] = [],
): VisionCoachAnalysis {
  const m = session.aggregateMetrics;
  const observations: string[] = [...m.motorCues];
  const recommendedFocus: string[] = [];

  if (m.cranioCervicalDeg !== null && m.cranioCervicalDeg >= 12) {
    recommendedFocus.push('Retracción cervical suave (Wall Chin Tucks) + pausas activas cada 50 min sentado.');
  }
  if (m.shoulderSlopeDeg !== null && m.shoulderSlopeDeg >= 5) {
    recommendedFocus.push('Control escapular bilateral (dominadas escapulares y remos horizontales lentos).');
  }
  if (m.trunkLeanDeg !== null && m.trunkLeanDeg >= 15) {
    recommendedFocus.push('Estabilidad de core antideslizamiento (Hollow Hold) y apertura pectoral.');
  }
  if (recommendedFocus.length === 0) {
    recommendedFocus.push('Mantener tracciones horizontales 2–3 veces por semana y movilidad torácica breve.');
  }
  if (observations.length === 0) {
    observations.push('Alineación general estable en los keyframes capturados.');
  }

  const summary =
    session.mode === 'static-posture'
      ? `Análisis 3D local (${session.keyframes.length} vistas): cuello ${m.cranioCervicalDeg ?? '—'}°, desnivel hombros ${m.shoulderSlopeDeg ?? '—'}° y tronco ${m.trunkLeanDeg ?? '—'}°.`
      : `Análisis 3D local de ${session.movementPreset ?? 'movimiento'} (${session.keyframes.length} keyframes): revisa simetría y control en el punto de máxima tensión.`;

  return {
    source: 'offline-3d-rules',
    privacyLevelUsed: session.privacyLevel,
    imagesSent: 0,
    summary,
    observations,
    recommendedFocus,
    warnings,
    generatedAt: now,
  };
}

/**
 * Executes Vision Coach through the configured BYOK Vision model when available,
 * gracefully degrading to local offline 3D rules if offline or unconfigured.
 */
export async function runVisionCoachPipeline(
  session: CaptureSessionPackage,
  opts: {
    provider?: ByokProviderPort | null;
    extraUserPrompt?: string;
    now?: string;
    signal?: AbortSignal;
  } = {},
): Promise<VisionCoachAnalysis> {
  const now = opts.now ?? new Date().toISOString();
  const provider = opts.provider;

  if (!provider || !provider.isConfigured()) {
    return buildOfflineVisionCoachReport(session, now, [
      'Sin proveedor Vision BYOK activo: análisis generado 100% offline con tus métricas 3D locales.',
    ]);
  }

  const { messages, imagesSent } = buildVisionCoachMessages(session, {
    extraUserPrompt: opts.extraUserPrompt,
  });

  try {
    const raw = await provider.complete({
      messages,
      task: imagesSent > 0 ? 'vision' : 'chat',
      expectJson: true,
      maxTokens: 900,
      temperature: 0.2,
      signal: opts.signal,
    });
    const parsed = parseVisionCoachResponse(raw, session.privacyLevel, imagesSent, now);
    if (parsed.ok) {
      return parsed.value;
    }
    return buildOfflineVisionCoachReport(session, now, [
      `La respuesta del modelo Vision fue descartada (${parsed.reason}); se usó el análisis 3D local.`,
    ]);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return buildOfflineVisionCoachReport(session, now, [
      `Error al consultar Vision LLM (${msg}); degradado al análisis 3D local offline.`,
    ]);
  }
}
