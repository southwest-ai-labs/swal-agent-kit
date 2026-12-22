# `@swal/agent-kit@0.3.1` — Checklist de Publicación y Remoto

## Pre-Flight verificado (Fase 0 — 2026-12-21)

- `package.json` incluye `"packageManager": "pnpm@9.12.0"` y `"repository.url": "git+https://github.com/southwest-ai-labs/swal-agent-kit.git"` (requeridos por `.github/workflows/release.yml` y `npm publish --provenance`).
- `package.json#files` limita `docs/` a `docs/ADR-*.md` y `docs/MULTIAPP_ADOPTION_GUIDE.md` (excluye `FINAL_RELEASE_PLAYBOOK_v0.3.1.md` y `SWAL_ECOSYSTEM_HANDOFF_v0.3.1.md` del tarball público).
- Verificación obligatoria antes de push: `pnpm run type-check`, `pnpm test` y `npm pack --dry-run` (confirmar 0 docs internos en el listado).

## Opción A — Publicar en npm público vía GitHub Actions (recomendada)

1. Crear repositorio en GitHub (`southwest-ai-labs/swal-agent-kit`) y añadir remoto:
   ```bash
   cd E:\proyectosSWAL\cores\swal-agent-kit
   git remote add origin https://github.com/southwest-ai-labs/swal-agent-kit.git
   git push -u origin main
   ```
2. Configurar `NPM_TOKEN` en *Settings → Secrets and variables → Actions* del repositorio.
3. Verificar/mover tag local `v0.3.1` al HEAD validado y publicar:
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
