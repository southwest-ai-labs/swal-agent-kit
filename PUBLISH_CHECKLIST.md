# `@swal/agent-kit@0.2.1` — Checklist de Publicación y Remoto

## Opción A — Publicar en npm público (recomendada, igual que `@swal/vault` y `@swal/ui`)

1. Crear repositorio en GitHub (`southwest-ai-labs/swal-agent-kit` o `iberi22/swal-agent-kit`) y añadir remoto:
   ```bash
   cd E:\proyectosSWAL\cores\swal-agent-kit
   git remote add origin https://github.com/southwest-ai-labs/swal-agent-kit.git
   git push -u origin main
   ```
2. Configurar `NPM_TOKEN` en *Settings → Secrets and variables → Actions* del repositorio.
3. Crear y subir tag de release:
   ```bash
   git tag -a v0.2.1 -m "Release @swal/agent-kit@0.2.1"
   git push origin v0.2.1
   ```
4. En **Shelf**, **Fize** y **GARA-G**, reemplazar referencias `file:` por `"@swal/agent-kit": "^0.2.1"` (en Shelf: actualizar **ambos** `apps/shelf/package.json` y `apps/shelf/apps/shelf-inventory/package.json`).

## Opción B — Consumo inmediato sin `NPM_TOKEN` (vía GitHub SHA)

Tras hacer `git push -u origin main`:
```json
"@swal/agent-kit": "github:southwest-ai-labs/swal-agent-kit#<COMMIT_SHA>"
```
