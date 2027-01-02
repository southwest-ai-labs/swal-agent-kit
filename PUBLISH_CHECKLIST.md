# `@swal/agent-kit` — Checklist de Publicación y Remoto

> **Preparado en local: `0.5.0`** (2026-12-29 22:54 COT, sobre `main @ 9878e3e`): agrega el subpath público `@swal/agent-kit/work` (`autonomy`, `leases`, `ready`, commit `9161df3`) y el soporte de **IP pinning (`allowed_ips`)** en `D1PersonalTokenStore` (`PERSONAL_MCP_TOKENS_ADD_ALLOWED_IPS_SQL`, commit `9878e3e`). Verificado localmente (`tsc` exit 0, `12/12` archivos · `58/58` tests PASS). **Requerido antes** de quitar los alias locales en `apps/studiocom` (`origin/main @ 77a02a9`, que consume tanto `@swal/agent-kit/work` como el IP pinning introducido en `e88e6a7`).
>
> **Última versión publicada en npm: `0.4.0`** (publicada a mano el 2026-12-29, sin `./work` ni `allowed_ips`): protocolo MCP `2026-07-28`, tokens personales y `@swal/agent-kit/governance`. El tag `v0.4.0` está en GitHub, pero el workflow falló con E404: falta el Trusted Publisher en npm.
>
> **Estado de Trusted Publisher (comprobado 2026-12-29):** aún **no** está configurado en npmjs.com. Cuando se configure (`southwest-ai-labs/swal-agent-kit`, workflow `release.yml`), bastará con empujar el tag `v0.5.0` para publicar con provenance.

## Pre-Flight verificado (Fase 0 — 2026-12-21)

- `package.json` incluye `"packageManager": "pnpm@9.12.0"` y `"repository.url": "git+https://github.com/southwest-ai-labs/swal-agent-kit.git"` (requeridos por `.github/workflows/release.yml` y `npm publish --provenance`).
- `package.json#files` limita `docs/` a `docs/ADR-*.md` y `docs/MULTIAPP_ADOPTION_GUIDE.md` (los docs internos no entran en el tarball público).
- Verificación obligatoria antes de push: `pnpm run type-check`, `pnpm test` y `npm pack --dry-run` (confirmar 0 docs internos en el listado).

## Opción A — Publicar en npm público vía GitHub Actions (recomendada)

1. Crear repositorio en GitHub (`southwest-ai-labs/swal-agent-kit`) y añadir remoto:
   ```bash
   cd E:\proyectosSWAL\cores\swal-agent-kit
   git remote add origin https://github.com/southwest-ai-labs/swal-agent-kit.git
   git push -u origin main
   ```
2. Activar **Trusted Publishing** (OIDC, sin `NPM_TOKEN`) en npmjs.com → `@swal/agent-kit` → *Settings → Trusted Publisher*: repositorio `southwest-ai-labs/swal-agent-kit`, workflow `release.yml`. El paquete debe existir, así que `0.3.1` se publica a mano; desde `0.3.2` publica el CI con provenance.
3. Subir el tag. `release.yml` omite `npm publish` si esa versión ya está en npm (`scripts/check-npm-version.sh`):
   ```bash
   git tag -f -a v0.3.1 -m "Release @swal/agent-kit@0.3.1"
   git push origin v0.3.1
   ```
4. Reemplazar las 5 referencias `file:` en el ecosistema usando el script canónico:
   ```bash
   node E:\proyectosSWAL\cores\swal-agent-kit\scripts\release-all-swal.mjs swap E:\proyectosSWAL --target "^0.3.1"
   ```
   Archivos objetivo: `apps/shelf/package.json`, `apps/shelf/apps/shelf-inventory/package.json`, `_worktrees/fize-agentic-f1/src-astro/package.json`, `_worktrees/gara-agentic-f1/packages/app-pwa/package.json` y `cores/swal-identity/worker/package.json`.

## Opción B — Consumo inmediato sin `NPM_TOKEN` (vía GitHub SHA)

Tras hacer `git push -u origin main`:
```bash
node E:\proyectosSWAL\cores\swal-agent-kit\scripts\release-all-swal.mjs swap E:\proyectosSWAL --target "github:southwest-ai-labs/swal-agent-kit#<COMMIT_SHA>"
```
