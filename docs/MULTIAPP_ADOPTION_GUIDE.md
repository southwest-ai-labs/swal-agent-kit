# Guía de adopción multi-app de `@swal/agent-kit@0.3.1` (15 minutos)

Receta práctica para adoptar el kit en **Fize** (`apps/hosteler-ia`), **Gara-G** (`apps/gara-g`) y **WorldExams** (`apps/worldexams` / `saberparatodos.space`), tomando como referencia real la integración de **Shelf** (`apps/shelf/apps/shelf-inventory/lib/shelf-agent/`).

Reglas del kit que aplican a todas las apps:

- **Tool-First:** la UI, el parser determinista Tier 1, el modelo local WebGPU/BYOK, el importador JSON y el servidor MCP invocan el mismo `ActionRegistry`.
- **Local-first real:** Tier 1 determinista funciona con 0 GPU, 0 red, 0 descargas y sin cuenta.
- **Sin dependencias obligatorias de runtime:** `@mlc-ai/web-llm`, Whisper, Kokoro y MediaPipe se cargan solo si la app los habilita explícitamente.
- **Privacidad fail-closed:** por defecto `strict-e2ee`; el acceso MCP remoto es voluntario (OAuth 2.1 PKCE) y nunca mezcla credenciales, PII ni campos clínicos en payloads/auditoría.

---

## 0. Instalación del paquete (1 min)

Referencia local al core hermano desde el `package.json` raíz del monorepo de la app:

```json
{
  "dependencies": {
    "@swal/agent-kit": "file:../../cores/swal-agent-kit"
  }
}
```

Si el paquete consumidor está anidado (ej. `apps/shelf/apps/shelf-inventory`), agrega también la ruta relativa correcta desde ese `package.json`:

```json
{
  "dependencies": {
    "@swal/agent-kit": "file:../../../../cores/swal-agent-kit"
  }
}
```

```bash
pnpm install --no-frozen-lockfile
pnpm install --frozen-lockfile   # verificar que el lockfile quedó sincronizado
```

- No agregues dependencias de GPU/visión/voz al inicio: solo se importan de forma perezosa dentro de workers cuando el usuario activa la función.
- El paquete exporta subrutas (`@swal/agent-kit/registry`, `/runtime`, `/providers`, `/voice`, `/vision`, `/auth`, `/mcp`) y también la entrada raíz con todos los tipos.

### 0.1 Regla obligatoria de Vite / Astro Dev Server (descubierta en Piloto #2 Shelf)

`@swal/agent-kit` declara peers opcionales (`@mlc-ai/web-llm`, `@mediapipe/tasks-vision`, `@huggingface/transformers`, `kokoro-js`) cargados vía `import(/* @vite-ignore */ pkg)`.
En modo desarrollo (`vite` / `astro dev`), Vite puede intentar pre-empaquetar `@swal/agent-kit` y fallar al resolver peers opcionales no instalados.

**Configuración obligatoria en `vite.config.ts` o `astro.config.mjs` de todo consumer:**

```ts
export default defineConfig({
  vite: { // (o raíz en vite.config.ts)
    optimizeDeps: {
      exclude: ['@swal/agent-kit', '@mlc-ai/web-llm', '@mediapipe/tasks-vision'],
    },
    worker: {
      format: 'es',
    },
  },
});
```

Además, en `VitePWA` -> `workbox.globIgnores`, excluir siempre pesos/runtimes pesados del precache inicial:

```ts
globIgnores: ['**/webllm*', '**/*.wasm', '**/*.task']
```

---

## 1. Adaptador de dominio: `ActionRegistry` (4 min)

Crea una carpeta `lib/<app>-agent/` (Shelf usa `apps/shelf/apps/shelf-inventory/lib/shelf-agent/`) con `actions.ts`, `runtime.ts`, `index.ts` y `*.test.ts`.

### 1.1 Puerto de contexto hacia el store real

No copies el estado de la app dentro del agente. Define un contexto que lea y mute el store/reducer/CRDT real:

```ts
import type { Product } from '<tipos-reales-de-tu-app>';

export interface MyAppState {
  products: Product[];
  // colecciones reales de la app
}

export interface MyAppAgentContext {
  getState(): MyAppState;
  upsertProduct(product: Product): void; // en la app: dispatch/thunk al reducer o CRDT
  removeProduct(id: string): void;
  now?(): string;
}
```

En producción, `upsertProduct` debe llamar al mismo `dispatch`/acción que usa la UI (en Shelf, `AppContext.dispatch` / sync CRDT). En tests usa un contexto en memoria equivalente a `createInMemoryShelfAgentContext`.

### 1.2 Registrar acciones reales (lectura y escritura reversible)

```ts
import {
  ActionRegistry,
  MemoryAgentStorage,
  isPlainObject,
  type ValidationResult,
} from '@swal/agent-kit';

export function createAppAgentRegistry(ctx: MyAppAgentContext) {
  const registry = new ActionRegistry<MyAppAgentContext>('mi-app', new MemoryAgentStorage());

  registry.register<{ query?: string }, unknown>({
    id: 'fize.menu.search',              // regex: min 2 segmentos, [a-z0-9] + camelCase, hasta 5 segmentos
    mcpName: 'fize_menu_search',         // regex: ^[a-z0-9_]+$
    version: '1.0.0',
    title: 'Buscar platos del menú',
    description: 'Búsqueda local de solo lectura en el menú de Fize.',
    risk: 'read',
    requiredScopes: ['fize:menu:read'],
    reversible: false,
    requiresHumanApprovalByDefault: false,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { query: { type: 'string', maxLength: 120 } },
    },
    validate(raw): ValidationResult<{ query?: string }> {
      if (!isPlainObject(raw)) {
        return { ok: false, issues: [{ path: '$', code: 'TYPE', message: 'Expected object' }] };
      }
      const allowed = ['query'];
      const unknown = Object.keys(raw).filter((k) => !allowed.includes(k));
      if (unknown.length) {
        return { ok: false, issues: unknown.map((k) => ({ path: k, code: 'UNKNOWN_FIELD', message: 'Not allowed' })) };
      }
      if (raw.query !== undefined && (typeof raw.query !== 'string' || raw.query.length > 120)) {
        return { ok: false, issues: [{ path: 'query', code: 'INVALID', message: 'query inválido' }] };
      }
      return { ok: true, value: { query: typeof raw.query === 'string' ? raw.query.trim() : undefined } };
    },
    execute(input, ctx) {
      const q = input.query?.toLowerCase() ?? '';
      const hits = ctx.getState().products.filter((p) => p.name.toLowerCase().includes(q));
      return { output: hits, entityIds: hits.map((p) => p.id), summary: `Encontrados ${hits.length}` };
    },
  });

  // Acción de escritura: propuesta + aprobación + undo
  registry.register<{ productId: string; delta: number }, unknown>({
    id: 'fize.stock.adjust',
    mcpName: 'fize_stock_adjust',
    version: '1.0.0',
    title: 'Ajustar stock',
    description: 'Ajusta stock con delta; reversible mediante undo.',
    risk: 'write',
    requiredScopes: ['fize:stock:write'],
    reversible: true,
    requiresHumanApprovalByDefault: true,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['productId', 'delta'],
      properties: {
        productId: { type: 'string', minLength: 1, maxLength: 120 },
        delta: { type: 'integer', minimum: -1000000, maximum: 1000000 },
      },
    },
    validate(raw, ctx) { /* valida tipos, rangos, existencia y stock no negativo */ },
    preview(input, ctx) {
      return {
        title: 'Ajustar stock',
        summary: `delta ${input.delta}`,
        hasCollisions: false,
        warnings: [],
        items: [{
          op: 'update', entityType: 'product', entityId: input.productId,
          label: input.productId, summary: `stock ${input.delta > 0 ? '+' : ''}${input.delta}`,
        }],
      };
    },
    execute(input, ctx) {
      const previous = ctx.getState().products.find((p) => p.id === input.productId);
      if (!previous) throw new Error('PRODUCT_NOT_FOUND');
      const updated = { ...previous, quantity: previous.quantity + input.delta };
      ctx.upsertProduct(updated);
      return {
        output: { productId: updated.id, quantity: updated.quantity },
        entityIds: [updated.id],
        summary: `Stock ${previous.quantity} -> ${updated.quantity}`,
        beforeSnapshot: { quantity: previous.quantity },
        afterSnapshot: { quantity: updated.quantity },
        undoPayload: { previousProduct: previous },
      };
    },
    undo(payload, ctx) {
      const { previousProduct } = payload as { previousProduct: Product };
      ctx.upsertProduct(previousProduct);
    },
  });

  return registry;
}
```

Semántica que ya resuelve el registro (no la reimplementes en cada app):

| Situación | Comportamiento |
|---|---|
| `origin: 'mcp' \| 'local-ai' \| 'json-import'` en acción `write`/`propose` | Devuelve `status: 'proposed'` y **no** muta el estado hasta `approveProposal`. |
| `origin: 'ui'` con `mode: 'direct'` | Ejecuta directo y emite `UndoReceipt`. |
| `idempotencyKey` repetido | Devuelve la propuesta existente sin duplicar. |
| `undoReceipt` / `undoLast` | Ejecuta `action.undo`, marca propuesta `reverted` y registra auditoría. |
| Payload con `__proto__`/`constructor`, claves médicas o >512 KB / profundidad 12 | Rechazado por `assertSafeJsonTree` antes de `validate`. |

Acciones recomendadas por app (usa los tipos reales de cada dominio):

| App | `appId` | Acciones mínimas | Notas de dominio |
|---|---|---|---|
| **Fize** (`apps/hosteler-ia`) | `fize` | `fize.menu.search` (read), `fize.orders.create` (write/undo: cancelar pedido y restaurar stock), `fize.kitchen.updateStatus` (write/undo), `fize.stock.adjust` (write/undo) | Comandas KDS y cocina offline; nunca incluyas datos de pago ni notas privadas del cliente en el payload. |
| **Gara-G** (`apps/gara-g`) | `gara-g` | `garag.vehicles.search` (read), `garag.quotes.create` (write/undo), `garag.workorders.updateStatus` (write/undo), `garag.parts.adjustStock` (write/undo) | Talleres y flotas; separa clientes/contactos de los payloads exportados. Prefijo de acción `garag.` (sin guion). |
| **WorldExams** (`apps/worldexams`) | `worldexams` | `worldexams.catalog.search` (read), `worldexams.practice.start` (write/propose con undo), `worldexams.studyplan.generate` (write/proposal reversible), `worldexams.progress.summary` (read) | Datos de estudiantes y respuestas son sensibles: `strict-e2ee` por defecto; no envíes identidad, respuestas correctas ni resultados individuales fuera del dispositivo. |

Referencia completa y probada: `apps/shelf/apps/shelf-inventory/lib/shelf-agent/actions.ts` (4 acciones, propuestas, idempotencia, undo y auditoría).

---

## 2. `GpuLeaseManager` (ADR-005): un solo runtime GPU pesado a la vez (3 min)

Nunca agregues otro worker WebLLM si la app ya tiene uno. Envuelve el motor existente con `ShelfWebLlmHost`/`WebLlmClientPort` y coordina todo con **una sola** instancia de `GpuLeaseManager`:

```ts
import { CapabilityRouter, GpuLeaseManager, type WebLlmClientPort } from '@swal/agent-kit';

const gpuLease = new GpuLeaseManager();

// Adaptador propio sobre el motor existente (ver ShelfWebLlmAdapter en
// apps/shelf/apps/shelf-inventory/lib/shelf-agent/runtime.ts como referencia).
// No crea un Worker nuevo: solo delega init/generate/unload al motor actual.
const webLlm: WebLlmClientPort = createExistingEngineAdapter({
  loadEngine: async (modelId, onProgress) => existingEngineLoader(modelId, onProgress),
  unloadEngine: async () => existingEngineUnload(),
  purgeCache: async () => existingCachePurge(),       // opcional
  onDeviceLost: (listener) => existingDeviceLostSource.subscribe(listener), // opcional
});

const router = new CapabilityRouter({
  registry,
  systemPromptBuilder,
  deterministicHandler,
  isFastDeterministicCommand,
  webLlmClient: webLlm,   // obligatorio pasar el adaptador: evita el worker por defecto duplicado
  gpuLease,
  byokProvider,            // opcional y deshabilitado por defecto
  probeEnv,                // inyectable en tests
});

// Registra los demás consumidores de VRAM para que liberen al ser desplazados:
gpuLease.register('whisper', () => voiceRecorder.cancel());
gpuLease.register('kokoro', () => voiceOutput.stop());
gpuLease.register('mediapipe', () => visionSession.close()); // solo si la app usa visión
// CapabilityRouter ya registra el holder 'webllm' con su propio releaser.
```

Checklist ADR-005:

- Un único `GpuLeaseManager` compartido entre WebLLM, voz y visión.
- No instanciar `new Worker(...)` ni duplicar `@mlc-ai/web-llm` / `@huggingface/transformers` / `kokoro-js` fuera del motor existente.
- `enableLocalGpu(presetId)` solo tras opt-in explícito del usuario (jamás descargar pesos al abrir la PWA).
- Propagar `device-lost`: el adaptador marca `state: 'error'` y el router degrada automáticamente a Tier 1.
- En `dispose()`: `await gpuLease.release()`, luego `router.dispose()` (llama `webLlm.dispose()`), cerrar voz y des-registrar holders.

Shelf lo implementa en `lib/shelf-agent/runtime.ts` (`ShelfWebLlmAdapter`) y lo cubre con el test de preempción `webllm -> kokoro -> recarga -> device-lost`.

---

## 3. Fallback determinista Tier 1 (2 min)

Toda app debe responder comandos locales sin modelo, sin red y sin GPU:

```ts
import type { DeterministicIntentHandler } from '@swal/agent-kit';

const deterministicHandler: DeterministicIntentHandler<MyAppAgentContext> = async (ctx) => {
  const text = ctx.text.trim();
  if (/^buscar\s+(.+)/i.test(text)) {
    const query = text.replace(/^buscar\s+/i, '');
    const res = await ctx.invokeAction('fize.menu.search', { query }, 'direct');
    return res.status === 'ok'
      ? { handled: true, reply: `Encontré ${(res.output as unknown[]).length} resultado(s).`, actionId: res.audit.actionId, data: res.output }
      : { handled: false, reply: 'No se pudo completar la búsqueda.' };
  }
  if (/^ajustar\s+stock\s+de\s+(.+?)\s+([+-]\d+)$/i.test(text)) {
    const match = /^ajustar\s+stock\s+de\s+(.+?)\s+([+-]\d+)$/i.exec(text)!;
    // resolver producto real y proponer (nunca ejecutar directo desde IA):
    // ctx.invokeAction('fize.stock.adjust', { productId, delta }, 'propose')
    return { handled: true, reply: 'Propuesta de ajuste lista para aprobar.' };
  }
  return { handled: false, reply: 'Puedo buscar, consultar resumen o proponer cambios en modo local.' };
};
```

- Pasa `isFastDeterministicCommand` al router para que comandos estructurados ("buscar…", "resumen", "vender 2…") se resuelvan en 0 ms/0 tokens antes de BYOK/GPU cuando `preferDeterministicFastCommands` está activo.
- Las escrituras invocadas desde Tier 1 usan `mode: 'propose'`: el usuario aprueba en la UI (`approveProposal`) y puede deshacer (`undoReceipt`).
- Cualquier fallo de BYOK/GPU cae al handler determinista y devuelve `tierUsed: 'tier1-rules'` + `degradedFrom` + `warnings`.
- Ejemplos por app: Fize `"pedido 2 hamburguesas"`, Gara-G `"buscar placa ABC123"`, WorldExams `"resumen de progreso"` / `"practicar 10 preguntas"`.

---

## 4. BYOK/OpenCode Go y voz (STT/TTS) opt-in (3 min)

### 4.1 Proveedor BYOK / OpenCode Go

- Deshabilitado por defecto (`DEFAULT_BYOK_CONFIG.enabled = false`, `apiKey: ''`).
- El preset OpenCode Go trae `REPLACE_CONNECTION_ID`; `validateProviderBaseUrl` lo rechaza y exige HTTPS (solo permite HTTP en localhost/LAN local) → falla cerrado hasta que el usuario configure su endpoint real y token.
- Configura en runtime:

```ts
import { OpenAiCompatibleProvider, DEFAULT_BYOK_CONFIG, BYOK_PROVIDER_PRESETS } from '@swal/agent-kit';

const provider = new OpenAiCompatibleProvider({
  ...DEFAULT_BYOK_CONFIG,
  enabled: userOptIn,
  presetId: 'opencode-go', // u 'ollama-local' | 'openai' | 'gemini-openai-compat' | 'custom'
  baseUrl: userBaseUrl,    // https://.../v1
  apiKey: userKey,         // solo en memoria/dispositivo, nunca en logs ni auditoría
  textModel: userModel,
});
router.setByokProvider(provider); // `isConfigured()` decide si se usa Tier 0.5
```

- No guardes `apiKey` en `AgentProposal`, `AuditEntry`, export E2EE ni telemetría.
- Deja que el router degrade: si BYOK falla y el WebGPU local está listo, intenta GPU local; si no, Tier 1.

### 4.2 Voz (notas de voz y respuestas habladas)

```ts
import { VoiceNoteRecorder, VoiceOutputController, DEFAULT_VOICE_PREFERENCES } from '@swal/agent-kit';

const prefs = { ...DEFAULT_VOICE_PREFERENCES, language: 'es-CO', ttsEnabled: userTtsOptIn, cooldownMs: 2500 };
const recorder = new VoiceNoteRecorder({
  mode: 'voice-note-byok',
  language: prefs.language,
  byokTranscriber: provider.isConfigured() ? { transcribe: (blob, o) => provider.transcribeAudio!(blob, o) } : null,
  localWhisperTranscriber, // opcional: worker Whisper local, adquiere lease 'whisper'
  gpuLease,
});
const output = new VoiceOutputController({ prefs, gpuLease, neuralTts /* opcional Kokoro */ });
```

- `VoiceOutputController` sanea markdown, respeta cooldown y hace fallback a `speechSynthesis` (0 descargas) si Kokoro no está activo.
- Whisper local y Kokoro toman el lease `whisper`/`kokoro`, liberando WebLLM vía `GpuLeaseManager`.
- No agregues facturación/créditos (`billing.ts`, `CreditMeter`, etc.): todas las apps SWAL son sin monetización integrada.

---

## 5. Frontera E2EE vs nube MCP: checklist obligatorio (2 min)

- **Modo por defecto:** `privacyMode: 'strict-e2ee'`. Toda función local (incluido Tier 1) debe funcionar sin cuenta ni backend.
- **Export a nube/MCP:** usa siempre `filterScopedMcpPayload(source, mode, allowedNamespaces)` (Shelf lo envuelve en `createShelfScopedMcpPayload`):
  - `strict-e2ee` devuelve `{}` y reporta todas las claves como `strippedKeys`.
  - `scoped-mcp-cloud` solo conserva namespaces permitidos y elimina recursivamente credenciales/PII (`email`, `phone`, `password`, `token`, `apiKey`, `privateNotes`, `byokConfig`, `vaultPassphrase`, …) y claves médicas (`diagnosis`, `injuries`, `medications`, …).
  - Antes del filtro, elimina vínculos a clientes/pacientes/estudiantes (Shelf quita `clientId`/`clientName` de `sales`).
- **Contratos:** prohíbe campos clínicos en inputs/outputs (`injuries`, `diagnosis`, `medications`, `symptoms`, `bloodPressure`, etc.); `assertSafeJsonTree` los rechaza con `FORBIDDEN_MEDICAL_FIELD`.
- **Validación estricta:** cada `validate` debe rechazar claves desconocidas (`UNKNOWN_FIELD`), números no finitos, arrays fuera de límite y strings fuera de rango.
- **MCP remoto (opcional):** registro voluntario + OAuth 2.1 con PKCE `S256` (`@swal/agent-kit/auth` y `@swal/agent-kit/mcp`), conexiones por dispositivo revocables, scopes granulares (`fize:*`, `garag:*`, `worldexams:*`) y auditoría sin credenciales ni notas privadas.
- **Auditoría:** guarda `beforeHash`/`afterHash`, ids de entidad, recibo de undo y estados; nunca el secreto ni el contenido clínico.

Checklist rápido:

- [ ] `privacyMode` por defecto `'strict-e2ee'`.
- [ ] Export scoped usa allowlist de namespaces + sanitización profunda.
- [ ] Sin PII (email/teléfono/contactos), credenciales ni campos médicos en propuestas/auditoría/telemetría.
- [ ] BYOK requiere opt-in, HTTPS y clave fuera de logs.
- [ ] Descargas de modelos/voz son opt-in explícito; Tier 1 funciona offline sin cuenta.
- [ ] MCP remoto revocable por dispositivo con PKCE y scopes mínimos.

---

## 6. Verificación y tests mínimos (1 min)

Comandos por app (adapta a sus scripts reales):

```bash
pnpm exec tsc --noEmit
pnpm exec vitest run <ruta-del-test-del-agente>
pnpm --dir <paquete-app> build
pnpm exec biome check <carpeta-lib-del-agente>
```

> Nota entorno: con Node 26 + Vitest/jsdom puede aparecer `localStorage is not defined` en tests que usan jsdom; ejecuta con `NODE_OPTIONS=--no-experimental-webstorage` si el runner hereda el `localStorage` experimental de Node.

Tests que toda app debe incluir (Shelf tiene 17 en `lib/shelf-agent/shelf-agent.test.ts`):

1. Registro y manifest (`exportManifest`, `exportMcpTools`, `exportLlmToolDefinitions`).
2. Lectura directa con filtros y validación estricta (campos desconocidos, campos médicos, rangos).
3. Escritura: propuesta por origen no-UI, idempotencia, aprobación, auditoría, undo y `ALREADY_REVERTED`.
4. Venta/orden/pedido: descuento de stock, totales y undo completo.
5. E2EE: `strict-e2ee` vacío; `scoped-mcp-cloud` conserva allowlist y elimina PII/credenciales/claves médicas anidadas.
6. Runtime Tier 1: intents reales offline sin `init`/`generateJson`/red.
7. BYOK: deshabilitado por defecto, URL placeholder rechazada, fallo de red degrada a Tier 1 con `degradedFrom`.
8. ADR-005: `GpuLeaseManager` preempta WebLLM (`state: unloaded`), adaptador no crea worker, `device-lost` degrada, `dispose()` deja holders vacíos.
9. Voz: preferencia de idioma, saneo de markdown, cooldown y modo deshabilitado.

---

## 7. Orden de trabajo sugerido (15 min reales)

1. (1 min) Agregar dependencia y verificar `pnpm install --frozen-lockfile`.
2. (4 min) Crear `lib/<app>-agent/actions.ts` con 3–4 acciones reales + contexto hacia el store/CRDT.
3. (3 min) Crear `runtime.ts` con `GpuLeaseManager`, adaptador del motor WebLLM existente, proveedor BYOK opt-in y voz.
4. (2 min) Parser determinista Tier 1 + `isFastDeterministicCommand`.
5. (2 min) Aplicar checklist E2EE y tests mínimos.
6. (3 min) `tsc --noEmit` + Vitest + build; commit en rama `feat/swal-agent-kit-adoption` con tag `checkpoint/pre-agent-kit` previo.

---

## 8. Mapa real de dominios del ecosistema SWAL (actualizado 2026-12-19)

| App | Repo / Carpeta | Stack | Dominio real & Contrato JSON | Claves extra en `e2ee-boundary` |
| :--- | :--- | :--- | :--- | :--- |
| **BioHuman** *(Piloto #1)* | `apps/biohuman` | Astro 7 + Svelte 5 + `@swal/ui` Bone | Entrenamiento, calistenia, postura 3D (`biohuman/agent-plan-v1`) | `strava*`, `posture-diary`, `blurredDataUrl`, campos médicos |
| **Shelf** *(Piloto #2)* | `apps/shelf` | React 19 + Vite + Tailwind v4 + Yjs | Inventario, ventas, compras, OCR facturas (`shelf/inventory-plan-v1`) | `cost` (rol `technician`), PII clientes/proveedores, `byokConfig` |
| **Fize** *(Piloto #3)* | `apps/hosteler-ia` | Astro + Svelte + `@swal/ui` Bone (`fize-theme.css`) + D1/R2 | Carta digital de restaurantes, categorías/platos/precios, pedidos WhatsApp, `/local/` offline (`fize/menu-plan-v1`) | `fize_session`, códigos de activación, datos fiscales/legales privados, `byokConfig` |
| **GARA-G** *(Piloto #4)* | `apps/gara-g` | Astro + Svelte + Tailwind v4 (sin preflight) + `@swal/ui` Taller (AGPL-3.0-only) | Vehículos/flotas/maquinaria, historial de mantenimiento, combustible, documentos, alertas, telemetría (`gara/maintenance-plan-v1`) | Documentos privados en `DocumentVault`, identidad/sesión magic-link, telemetría cruda con ubicación, `byokConfig` |
| **WorldExams / Campus** | `apps/worldexams` | Astro / Cloudflare Workers + D1/R2 + Rust Campus Hub | Exámenes, bancos de preguntas, borradores institucionales (MCP `campus-mcp.ts`) | Datos personales de menores/estudiantes, credenciales institucionales |

---

## 9. Reglas de higiene TypeScript y portabilidad por app

- **Fize (`hosteler-ia`):** TypeScript estricto absoluto — **prohibido** `as any`, `@ts-ignore` y `@ts-expect-error`. Cero trailers de IA en commits.
- **GARA-G (`gara-g`):** Respetar licencia `AGPL-3.0-only` en la app (el núcleo `@swal/agent-kit` sigue Apache-2.0 sin lógica de red propietaria) y respetar `tailwind` sin `preflight`.
- **Referencia portable antes de CI/push:** Nunca pushear `package.json` con rutas locales `"file:../../../../cores/swal-agent-kit"` si el repo corre CI o builds aislados; publicar o referenciar por git SHA / paquete npm.

---

## 10. Patrón Oficial de MCP Federado (`@swal/agent-kit@0.3.1`, ADR-007 & ADR-008)

Ninguna app SWAL debe crear tablas `mcp_users` ni `mcp_passkeys` propias. Cada app expone un **Resource Server MCP Federado** que confía en el Authorization Server central `https://id.swal.network` (`cores/swal-identity`):

1. **Variables obligatorias en `[vars]` de `workers/mcp/wrangler.toml`:**
   ```toml
   [vars]
   SWAL_IDP_URL = "https://id.swal.network"
   MCP_RESOURCE_URL = "https://mcp.<app>.swal.network/mcp"
   ```
   *(Fijar `MCP_RESOURCE_URL` evita que la audiencia `aud` dependa del header `Host`.)*

2. **Secretos obligatorios antes de desplegar un Resource Server MCP:**
   - `SWAL_IDP_PUBLIC_JWK`: Llave pública ECDSA P-256 de `id.swal.network`.
   - `SWAL_INTROSPECT_KEY`: Secreto compartido servicio-a-servicio para `POST /oauth/introspect`.
   - Si falta `MCP_DB`, `SWAL_IDP_PUBLIC_JWK` o `SWAL_INTROSPECT_KEY`, el Worker DEBE responder `503 { configured: false }` (fail-closed).

3. **Cableado mínimo del Worker MCP (`workers/mcp/index.ts`):**
   ```ts
   import {
     D1RateLimiter,
     D1ResourceServerStore,
     FederatedMcpResourceServer,
     createRemoteIntrospectionChecker,
     importSwalPublicJwk,
   } from '@swal/agent-kit';

   const isRevoked = createRemoteIntrospectionChecker({
     idpBaseUrl: env.SWAL_IDP_URL,
     introspectKey: env.SWAL_INTROSPECT_KEY,
   });
   ```

4. **Compatibilidad de tipos D1 con `@swal/identity` (sin `as any`):**
   - `@swal/identity` exige `success: boolean` en `all()`, mientras `D1DatabaseLike` de `@swal/agent-kit` lo deja opcional. Cuando un Worker use ambos paquetes en el mismo binding (`IDENTITY_DB`), tipar el binding como intersección:
     `IDENTITY_DB?: D1DatabaseLike & IdentityD1DatabaseLike;` (0 `as any`, `tsc --noEmit` limpio).

5. **Herramienta de Release multi-repo incluida (`scripts/release-all-swal.mjs`):**
   - `node scripts/release-all-swal.mjs swap E:\proyectosSWAL --target "^0.3.1" --dry-run`
   - `node scripts/release-all-swal.mjs smoke https://id.swal.network --app identity`
