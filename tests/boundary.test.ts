import { describe, expect, it } from 'vitest';
import pkg from '../package.json';

const sourceFiles = import.meta.glob<string>('../src/**/*.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
});

describe('standalone package boundary', () => {
  it('loads the complete src tree', () => {
    expect(Object.keys(sourceFiles).length).toBeGreaterThan(20);
  });

  it('contains zero references to any consumer application name in src/', () => {
    const offenderPattern = /biohuman/i;
    const offenders = Object.entries(sourceFiles)
      .filter(([, content]) => offenderPattern.test(content))
      .map(([file]) => file);

    expect(offenders).toEqual([]);
  });

  it('declares zero runtime dependencies and only typescript/vitest as devDependencies', () => {
    expect((pkg as Record<string, unknown>).dependencies).toBeUndefined();
    expect(Object.keys(pkg.devDependencies ?? {}).sort()).toEqual(['typescript', 'vitest']);
    expect(pkg.license).toBe('Apache-2.0');
  });
});
