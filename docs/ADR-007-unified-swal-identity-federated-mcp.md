# ADR-007: Identidad Única SWAL (SSO Global) + Resource Servers MCP Federados por App

- **Estado:** Aceptado (Ola D — 2026-12-19)
- **Ámbito:** `@swal/agent-kit@0.3.0`, `@swal/identity`, `apps/biohuman`, `apps/shelf`, `apps/hosteler-ia` (Fize), `apps/gara-g` (GARA-G)
- **Excepción explícita:** `apps/worldexams` (SaberParaTodos Campus) conserva su identidad institucional escolar aislada (`worldexams-ranked` D1, privacidad de menores, sin acoplamiento `$SWAL`).

## Problema detectado

Durante las fases F5–Ola C, cada app recibió un Worker MCP con sus propias tablas `mcp_users`, `mcp_passkeys`, `mcp_oauth_codes`, `mcp_grants` y `mcp_connections`. Esto creaba cuentas de usuario fragmentadas por app, cuando en realidad **todos los usuarios pertenecen al mismo ecosistema SWAL**, mientras que **los datos de negocio sí deben permanecer aislados por app** (`SWAL_GOAL_CANONICAL.md`). Además, Fize y GARA-G habían dejado `MemoryMcpAuthStore` en sus Workers en lugar de D1 real.

## Decisión arquitectónica (RFC 9728 + RFC 8707)

Separar estrictamente el **Plano de Identidad (Global SWAL)** del **Plano de Datos de Negocio (Aislado por App)**:

```text
                ┌───────────────────────────────────────────────────────┐
                │   PLANO DE IDENTIDAD ÚNICO (1 solo backend SWAL)      │
                │   id.swal.network  (basado en @swal/identity + D1)    │
                │   - swal_users / passkeys / magic-link (@swal/identity)│
                │   - OAuth 2.1 PKCE (/oauth/authorize, /oauth/token)   │
                │   - Grants y conexiones multi-app + Kill Switch global│
                │   - Emite JWT firmado con sub=swal_user_id y aud=app  │
                └──────────────────────────┬────────────────────────────┘
                                           │  Token firmado (aud estricto)
            ┌──────────────────────────────┼──────────────────────────────┐
            ▼                              ▼                              ▼
┌───────────────────────┐    ┌───────────────────────────┐    ┌───────────────────────┐
│ biohuman-mcp          │    │ shelf-mcp / fize-mcp      │    │ gara-mcp              │
│ Resource Server puro  │    │ Resource Server puro      │    │ Resource Server puro  │
│ - 0 tabla mcp_users   │    │ - 0 tabla mcp_users       │    │ - 0 tabla mcp_users   │
│ - Valida iss+aud+exp  │    │ - Valida iss+aud+exp      │    │ - Valida iss+aud+exp  │
│ - D1: solo snapshots  │    │ - D1: solo snapshots      │    │ - D1: solo snapshots  │
│   + audit + rateLimit │    │   + audit + rateLimit     │    │   + audit + rateLimit │
└───────────────────────┘    └───────────────────────────┘    └───────────────────────┘
```

### Invariantes de seguridad

1. **Un usuario SWAL, aislamiento total de audiencia (`aud`):** Un token emitido para `https://mcp.biohuman.swal.network/mcp` lleva `aud: "https://mcp.biohuman.swal.network/mcp"`. Si se presenta en Shelf, Fize o GARA-G, `FederatedMcpResourceServer` lo rechaza con `401 AUDIENCE_MISMATCH`.
2. **Cero duplicación de usuarios en los Workers por app:** Los Resource Servers por app solo almacenan `mcp_scoped_snapshots` (clave `(swal_user_id, namespace)`), `mcp_audit_log` y `mcp_rate_limits` usando `D1RateLimiter` y `D1ResourceServerStore` compartidos desde `@swal/agent-kit/mcp`.
3. **Revocación y Kill Switch:** El IdP central puede revocar una conexión (`jti`) o pausar un usuario (`sub`), y cada Resource Server soporta verificación contra un `isRevoked` hook además de TTL corto en los access tokens (15–60 min).
4. **Offline-first intacto:** Ninguna PWA obliga a iniciar sesión para funcionar offline. El login SWAL sigue siendo 100% opt-in.
