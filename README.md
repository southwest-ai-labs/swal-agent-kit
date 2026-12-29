# @swal/agent-kit

Kit agéntico portable (cero dependencias obligatorias, licencia Apache-2.0) para aplicaciones local-first del ecosistema SWAL. Su núcleo es Tool-First: la UI, el runtime WebGPU local, el importador JSON y el servidor MCP invocan exactamente el mismo `ActionRegistry`.

## Módulos incluidos

- `@swal/agent-kit/registry`: `ActionRegistry` Tool-First con validación estricta, cola de propuestas aprobables, `UndoReceipt` y `AuditEntry`.
- `@swal/agent-kit/runtime`: `CapabilityRouter` de 5 tiers (Mesh -> BYOK/OpenCode Go -> WebGPU Full/Móvil -> Built-in/Reglas), `GpuLeaseManager` (ADR-005) y Worker WebLLM aislado.
- `@swal/agent-kit/providers`: Conector OpenAI-compatible (OpenCode Go, Ollama/Xavier LAN, Gemini, OpenAI) con soporte texto, visión multimodal y STT.
- `@swal/agent-kit/voice`: Notas de voz bidireccionales (`VoiceNoteRecorder` + `VoiceOutputController` con cooldown + Workers lazy Whisper/Kokoro).
- `@swal/agent-kit/vision`: Biomecánica 3D invariante a distancia, máquina de 4 keyframes automáticos, guía postural por voz, blur facial local en `<canvas>`, esqueleto SVG anónimo y cargador lazy MediaPipe coordinado con `GpuLeaseManager`.
- `@swal/agent-kit/auth` y `@swal/agent-kit/mcp`: WebCrypto PKCE `S256`, frontera E2EE, `FederatedMcpResourceServer` Streamable HTTP fail-closed, negociación de protocolo `2026-07-28` + fallback legacy (`protocol.ts`) y tokens personales D1 con sesión JWT efímera (`personal-tokens.ts`).
- `@swal/agent-kit/governance`: Políticas de riesgo/impacto, quórum M-de-N, `admin_bootstrap_grants` (`draft_only`) y modo autónomo controlado.
- `@swal/agent-kit/work`: Autonomía por clase de acción (`auto`, `notify`, `ask`, `never`; gana la más estricta y sin elegir nada se pregunta siempre), reserva atómica de trabajo en D1 con vencimiento (`D1WorkLeases`) y qué trabajo está listo (`pendingBefore`, `findWorkLoop`).

## Integraciones opcionales (instalación bajo demanda)

El paquete no tiene dependencias de runtime. Los workers cargan de forma perezosa únicamente si la app consumidora decide activarlos:

- `@mlc-ai/web-llm` — LLM WebGPU local (Tier 2/3).
- `@mediapipe/tasks-vision` — Pose 3D en cámara.
- `@huggingface/transformers` — Whisper local offline.
- `kokoro-js` — TTS neuronal local.

Tier 1 determinista funciona siempre con 0 GPU, 0 descargas y 0 red.

## Scripts

```bash
pnpm install
pnpm run type-check
pnpm test
```

## Licencia

Apache-2.0. Ver [LICENSE](./LICENSE).
