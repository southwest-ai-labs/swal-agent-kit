# ADR-008: Sesión Canónica `@swal/identity`, Rutas Interactivas de `id.swal.network` e Introspección Fail-Closed

- **Estado:** Aceptado (Ola E2 — 2026-12-20)
- **Complementa:** ADR-007 (Identidad Única SWAL + Resource Servers MCP Federados)

## Decisiones

### 1. Organización canónica y sesión MagicLink en `id.swal.network`
- `IdentityService.verifySession(rawCookieToken, expectedOrganization)` exige un identificador de organización explícito.
- El Worker central `swal-identity` usa `SWAL_IDP_ORG_ID = "swal-network"` (configurable por `[vars]`) para separar las sesiones de identidad global SWAL de las organizaciones industriales de EMSIN dentro de la misma D1 `swal-identity-control-plane` (`memberships` y `challenge_sessions` intactas).
- La sesión del usuario se transporta en cookie **`__Host-swal_session`** (`HttpOnly; Secure; SameSite=Lax; Path=/`), con fallback `swal_session` únicamente para desarrollo local en `localhost`.

### 2. Rutas interactivas del Authorization Server (`id.swal.network`)
Todas las rutas mutadoras de usuario exigen sesión válida verificada por `IdentityService.verifySession(...)`:
- `POST /auth/session/redeem`: Canjea el `challengeToken` del MagicLink vía `IdentityService.redeem()` y emite la cookie `Set-Cookie`.
- `POST /auth/session/logout`: Revoca la sesión vía `IdentityService.revokeSession()` y expira la cookie.
- `POST /oauth/authorize`: Verifica sesión + `Origin` permitido (anti-CSRF), valida `audience` registrada (`RFC 8707`), `code_challenge_method=S256` y `scopes`, emite código OAuth de 5 min ligado a `actor.actor_id` y `actor.role`.
- `GET /api/mcp/connections`: Lista las conexiones multi-app activas y revocadas de `actor.actor_id`.
- `POST /oauth/revoke`: Revoca individualmente un `jti` o un `grant_id` perteneciente a `actor.actor_id`.
- `POST /api/mcp/kill-switch`: Pausa o reanuda el acceso MCP global de `actor.actor_id` en todas las apps al instante.

### 3. Introspección Fail-Closed y TTL de 900s en los 4 Resource Servers MCP
- `SWAL_ACCESS_TOKEN_TTL_SEC` se fija en **`900`** (15 minutos).
- Cada Resource Server MCP (`biohuman-mcp`, `shelf-mcp`, `fize-mcp`, `gara-mcp`) fija su `MCP_RESOURCE_URL` explícita en `[vars]` de su `wrangler.toml` (audiencia 100% determinista) y cablea `isRevoked: createRemoteIntrospectionChecker(...)` desde `@swal/agent-kit@0.3.1` contra `POST https://id.swal.network/oauth/introspect` con el secreto `SWAL_INTROSPECT_KEY`.
- **Fail-closed obligatorio:** Si `SWAL_INTROSPECT_KEY` no está configurado en el Worker o si `/oauth/introspect` falla/expira (timeout 3s), la petición es rechazada (`503` o `401 REVOKED`) para que un token revocado nunca pase durante una falla de red.

### 4. Frontera de Licencias
- `cores/swal-identity`: **`AGPL-3.0-or-later`** (alineado con `packages/identity` AGPL-3.0 y servicio de red).
- `cores/swal-agent-kit`: **`Apache-2.0`** (librería compartida sin lógica de red propietaria).
