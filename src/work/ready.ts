// @swal/agent-kit/work — Which work can start now, and why the rest cannot.

export interface WorkNode {
  id: string;
  done: boolean;
  /** Work that must be finished first. An id that no longer exists does not block. */
  after?: readonly string[];
}

/** For each unfinished item, the unfinished ids it waits for. An empty list means it is ready. */
export function pendingBefore(nodes: readonly WorkNode[]): Map<string, string[]> {
  const open = new Set(nodes.filter((n) => !n.done).map((n) => n.id));
  return new Map(nodes.filter((n) => !n.done).map((n) => [n.id, (n.after ?? []).filter((id) => open.has(id))]));
}

/** The first loop found (a → b → a), or null. Work in a loop would never be ready. */
export function findWorkLoop(nodes: readonly WorkNode[]): string[] | null {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const settled = new Set<string>();
  for (const root of nodes) {
    // Iterative on purpose: a long chain must not exhaust the stack.
    const path: string[] = [];
    const onPath = new Set<string>();
    const stack: { id: string; leave?: boolean }[] = [{ id: root.id }];
    while (stack.length) {
      const { id, leave } = stack.pop()!;
      if (leave) {
        path.pop();
        onPath.delete(id);
        settled.add(id);
        continue;
      }
      if (onPath.has(id)) return [...path.slice(path.indexOf(id)), id];
      if (settled.has(id) || !byId.has(id)) continue;
      path.push(id);
      onPath.add(id);
      stack.push({ id, leave: true }, ...(byId.get(id)!.after ?? []).map((next) => ({ id: next })));
    }
  }
  return null;
}
