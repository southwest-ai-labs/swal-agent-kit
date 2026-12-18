import { describe, expect, it } from 'vitest';
import { GpuLeaseManager } from '../src/runtime/gpu-lease';

describe('GpuLeaseManager (ADR-005 mutually exclusive GPU/VRAM)', () => {
  it('releases the active holder before handing the lease to the next runtime', async () => {
    const lease = new GpuLeaseManager();
    const events: string[] = [];

    lease.register('webllm', async () => {
      events.push('release:webllm');
    });
    lease.register('mediapipe', async () => {
      events.push('release:mediapipe');
    });

    await lease.acquire('webllm');
    expect(lease.getActiveHolder()).toBe('webllm');
    expect(lease.getSnapshot().transitions).toBe(1);

    await lease.acquire('mediapipe');
    expect(events).toEqual(['release:webllm']);
    expect(lease.getActiveHolder()).toBe('mediapipe');
    expect(lease.getSnapshot().transitions).toBe(2);

    // Re-acquiring the same active holder is a no-op.
    await lease.acquire('mediapipe');
    expect(lease.getActiveHolder()).toBe('mediapipe');
    expect(lease.getSnapshot().transitions).toBe(2);

    // Releasing with a mismatched holder does nothing.
    await lease.release('webllm');
    expect(lease.getActiveHolder()).toBe('mediapipe');

    await lease.release('mediapipe');
    expect(lease.getActiveHolder()).toBeNull();
    expect(events).toEqual(['release:webllm', 'release:mediapipe']);
  });

  it('serializes concurrent acquisitions and tolerates failing releasers', async () => {
    const lease = new GpuLeaseManager();
    const order: string[] = [];

    lease.register('webllm', () => {
      order.push('unload:webllm');
      throw new Error('simulated GPU context loss');
    });
    lease.register('whisper', () => {
      order.push('unload:whisper');
    });
    lease.register('kokoro', () => {
      order.push('unload:kokoro');
    });

    const first = lease.acquire('webllm');
    const second = lease.acquire('whisper');
    const third = lease.acquire('kokoro');
    await Promise.all([first, second, third]);

    expect(order).toEqual(['unload:webllm', 'unload:whisper']);
    expect(lease.getActiveHolder()).toBe('kokoro');
    expect(lease.getSnapshot().transitions).toBe(3);

    const snapshots: string[] = [];
    const unsubscribe = lease.subscribe((snap) => {
      snapshots.push(String(snap.activeHolder));
    });
    expect(snapshots[0]).toBe('kokoro');
    await lease.release('kokoro');
    expect(snapshots[snapshots.length - 1]).toBe('null');
    unsubscribe();
  });
});
