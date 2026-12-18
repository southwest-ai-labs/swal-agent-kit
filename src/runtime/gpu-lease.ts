// @swal/agent-kit/runtime — Exclusive GPU/VRAM lease coordinator (ADR-005)
// Ensures only one heavy GPU runtime (webllm, whisper, kokoro, mediapipe) holds VRAM at a time on mobile.

export type GpuLeaseHolder = 'webllm' | 'whisper' | 'kokoro' | 'mediapipe' | (string & {});

export interface GpuLeaseSnapshot {
  activeHolder: GpuLeaseHolder | null;
  acquiredAt: string | null;
  registeredHolders: GpuLeaseHolder[];
  transitions: number;
}

export class GpuLeaseManager {
  private readonly releasers = new Map<GpuLeaseHolder, () => Promise<void> | void>();
  private activeHolder: GpuLeaseHolder | null = null;
  private acquiredAt: string | null = null;
  private transitions = 0;
  private lock: Promise<void> = Promise.resolve();
  private listeners = new Set<(snap: GpuLeaseSnapshot) => void>();

  register(holder: GpuLeaseHolder, releaseFn: () => Promise<void> | void): () => void {
    this.releasers.set(holder, releaseFn);
    this.emit();
    return () => {
      this.releasers.delete(holder);
      if (this.activeHolder === holder) {
        this.activeHolder = null;
        this.acquiredAt = null;
      }
      this.emit();
    };
  }

  getActiveHolder(): GpuLeaseHolder | null {
    return this.activeHolder;
  }

  getSnapshot(): GpuLeaseSnapshot {
    return {
      activeHolder: this.activeHolder,
      acquiredAt: this.acquiredAt,
      registeredHolders: Array.from(this.releasers.keys()),
      transitions: this.transitions,
    };
  }

  subscribe(listener: (snap: GpuLeaseSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => this.listeners.delete(listener);
  }

  /**
   * Acquires exclusive GPU access for `holder`, gracefully releasing the previous holder first.
   */
  acquire(holder: GpuLeaseHolder, now = new Date().toISOString()): Promise<void> {
    const run = async () => {
      if (this.activeHolder === holder) return;
      if (this.activeHolder !== null) {
        const prev = this.activeHolder;
        const releaseFn = this.releasers.get(prev);
        this.activeHolder = null;
        this.acquiredAt = null;
        if (releaseFn) {
          try {
            await releaseFn();
          } catch {
            // Never block next holder if previous GPU context already died
          }
        }
      }
      this.activeHolder = holder;
      this.acquiredAt = now;
      this.transitions += 1;
      this.emit();
    };
    const next = this.lock.then(run, run);
    this.lock = next.catch(() => {});
    return next;
  }

  release(holder?: GpuLeaseHolder): Promise<void> {
    const run = async () => {
      if (this.activeHolder === null) return;
      if (holder && this.activeHolder !== holder) return;
      const target = this.activeHolder;
      const releaseFn = this.releasers.get(target);
      this.activeHolder = null;
      this.acquiredAt = null;
      if (releaseFn) {
        try {
          await releaseFn();
        } catch {
          // ignore
        }
      }
      this.emit();
    };
    const next = this.lock.then(run, run);
    this.lock = next.catch(() => {});
    return next;
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const l of this.listeners) l(snap);
  }
}
