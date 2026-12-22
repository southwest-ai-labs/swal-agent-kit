#!/usr/bin/env node
/**
 * Permanent multi-repo release helper for SWAL Agentic Ecosystem (@swal/agent-kit@0.3.1+):
 *   1. `swap`: Replaces local `file:...cores/swal-agent-kit` refs across all 5 package.json files.
 *   2. `smoke`: Verifies live HTTP 200 endpoints for id.swal.network and the 4 SWAL PWAs.
 *   3. `status`: Prints a compact table of current branch/HEAD/latest tag across the 6 repos.
 *
 * Usage:
 *   node scripts/release-all-swal.mjs status E:\proyectosSWAL
 *   node scripts/release-all-swal.mjs swap E:\proyectosSWAL --target "^0.3.1" --dry-run
 *   node scripts/release-all-swal.mjs swap E:\proyectosSWAL --target "^0.3.1"
 *   node scripts/release-all-swal.mjs smoke https://id.swal.network --app identity
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';

const cmd = process.argv[2];

if (cmd === 'status') {
  const root = process.argv[3] || process.cwd();
  const repos = [
    'cores/swal-agent-kit',
    'cores/swal-identity',
    'apps/biohuman',
    'apps/shelf',
    '_worktrees/fize-agentic-f1',
    '_worktrees/gara-agentic-f1',
  ];
  const git = (cwd, args) => {
    try {
      return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    } catch {
      return null;
    }
  };
  for (const rel of repos) {
    const dir = join(root, rel);
    if (!existsSync(dir)) {
      console.log(`[MISSING] ${rel}`);
      continue;
    }
    const branch = git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']) || 'N/A';
    const head = git(dir, ['rev-parse', '--short', 'HEAD']) || 'N/A';
    const tag = git(dir, ['describe', '--tags', '--exact-match']) || git(dir, ['describe', '--tags', '--abbrev=0']) || 'N/A';
    const remote = git(dir, ['remote', 'get-url', 'origin']) || 'N/A';
    const dirty = (git(dir, ['status', '--short']) || '').split('\n').filter(Boolean).length;
    console.log(`${rel.padEnd(30)} | ${branch} @ ${head} | tag=${tag} | dirty=${dirty} | origin=${remote}`);
  }
  process.exit(0);
}

if (cmd === 'swap') {
  const root = process.argv[3] || process.cwd();
  const tIdx = process.argv.indexOf('--target');
  const targetSpec = tIdx !== -1 ? process.argv[tIdx + 1] : '^0.3.1';
  const dryRun = process.argv.includes('--dry-run');

  const candidates = [
    'apps/shelf/package.json',
    'apps/shelf/apps/shelf-inventory/package.json',
    '_worktrees/fize-agentic-f1/src-astro/package.json',
    '_worktrees/gara-agentic-f1/packages/app-pwa/package.json',
    'cores/swal-identity/worker/package.json',
    'apps/hosteler-ia/src-astro/package.json',
    'apps/gara-g/packages/app-pwa/package.json',
  ];

  let count = 0;
  for (const rel of candidates) {
    const full = join(root, rel);
    if (!existsSync(full)) continue;
    const pkg = JSON.parse(readFileSync(full, 'utf8'));
    let touched = false;
    for (const sec of ['dependencies', 'devDependencies']) {
      const val = pkg[sec]?.['@swal/agent-kit'];
      if (typeof val === 'string' && val.startsWith('file:')) {
        console.log(`[${dryRun ? 'DRY-RUN' : 'UPDATE'}] ${rel} (${sec}): "${val}" -> "${targetSpec}"`);
        pkg[sec]['@swal/agent-kit'] = targetSpec;
        touched = true;
      }
    }
    if (touched) {
      count += 1;
      if (!dryRun) writeFileSync(full, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
    }
  }
  console.log(`Swap complete: ${count} file(s) matched (mode=${dryRun ? 'dry-run' : 'write'}).`);
  process.exit(0);
}

if (cmd === 'smoke') {
  const baseUrl = (process.argv[3] || '').replace(/\/+$/, '');
  const aIdx = process.argv.indexOf('--app');
  const app = aIdx !== -1 ? process.argv[aIdx + 1] : 'identity';
  const routes = {
    identity: ['/health', '/.well-known/oauth-authorization-server', '/.well-known/jwks.json'],
    biohuman: ['/', '/agente', '/postura', '/agent-rules.md', '/llms.txt', '/exercises-index.json', '/schemas/agent-plan-v1.schema.json'],
    shelf: ['/', '/agent-rules.md', '/llms.txt', '/schemas/inventory-plan-v1.schema.json'],
    fize: ['/', '/local/agente', '/agent-rules.md', '/llms.txt', '/schemas/menu-plan-v1.schema.json'],
    'gara-g': ['/', '/agente', '/agent-rules.md', '/llms.txt', '/schemas/maintenance-plan-v1.schema.json'],
  };
  const paths = routes[app] ?? routes.identity;
  let failed = 0;
  for (const p of paths) {
    const url = `${baseUrl}${p}`;
    try {
      const res = await fetch(url);
      const body = await res.text();
      const ok = res.status === 200 && body.length > 10;
      if (p.endsWith('.json')) JSON.parse(body);
      console.log(`[${ok ? 'OK' : 'FAIL'}] ${res.status} ${url} (${body.length} bytes)`);
      if (!ok) failed += 1;
    } catch (err) {
      console.error(`[FAIL] ${url}: ${err instanceof Error ? err.message : String(err)}`);
      failed += 1;
    }
  }
  if (failed > 0) process.exit(1);
  console.log(`ALL ${paths.length} smoke checks PASSED for ${app}.`);
  process.exit(0);
}

console.error('Usage: node scripts/release-all-swal.mjs <status|swap|smoke> ...');
process.exit(1);
