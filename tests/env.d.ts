interface ImportMeta {
  glob<T = unknown>(
    pattern: string,
    options?: { query?: string; import?: string; eager?: boolean },
  ): Record<string, T>;
}

// Only what the tests use: the kit has no Node types on purpose.
declare module 'node:sqlite' {
  export type SQLInputValue = null | number | bigint | string | Uint8Array;
  export class DatabaseSync {
    constructor(path: string);
    exec(sql: string): void;
    prepare(sql: string): {
      get(...values: SQLInputValue[]): unknown;
      all(...values: SQLInputValue[]): unknown[];
      run(...values: SQLInputValue[]): { changes: number | bigint };
    };
  }
}
