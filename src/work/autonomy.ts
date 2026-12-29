// @swal/agent-kit/work — What an agent may do on its own, decided per kind of action.
// The app names its action classes; the owner picks a level for each. Nothing chosen yet means every action asks.

/** `auto`: do it. `notify`: do it and tell the owner. `ask`: wait for a person. `never`: refuse. */
export type AutonomyLevel = 'auto' | 'notify' | 'ask' | 'never';

/** From most to least freedom. */
export const AUTONOMY_LEVELS: readonly AutonomyLevel[] = ['auto', 'notify', 'ask', 'never'];

export interface AutonomyClass<K extends string = string> {
  id: K;
  /** Level offered when the owner turns autonomy on. */
  suggested: AutonomyLevel;
  /** Always waits for a person: no stored level can lower it. */
  locked?: boolean;
}

export type AutonomyLevels<K extends string = string> = Partial<Record<K, AutonomyLevel>>;

const rank = (level: AutonomyLevel): number => AUTONOMY_LEVELS.indexOf(level);
const isLevel = (value: unknown): value is AutonomyLevel => AUTONOMY_LEVELS.includes(value as AutonomyLevel);

/** Keeps known classes with a valid level. Locked classes are never stored. */
export function cleanAutonomyLevels<K extends string>(classes: readonly AutonomyClass<K>[], raw: unknown): AutonomyLevels<K> {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const levels: AutonomyLevels<K> = {};
  for (const { id, locked } of classes) {
    const value = Object.hasOwn(input, id) ? input[id] : undefined;
    if (!locked && isLevel(value)) levels[id] = value;
  }
  return levels;
}

export const suggestedAutonomy = <K extends string>(classes: readonly AutonomyClass<K>[]): AutonomyLevels<K> =>
  cleanAutonomyLevels(classes, Object.fromEntries(classes.map((c) => [c.id, c.suggested])));

/**
 * One request can touch several classes: the strictest one decides for the whole request.
 * Unknown classes, missing levels and an empty list all ask.
 */
export function decideAutonomy<K extends string>(
  classes: readonly AutonomyClass<K>[],
  levels: AutonomyLevels<K> | null | undefined,
  touched: readonly K[],
): { level: AutonomyLevel; because: K | null } {
  let result: { level: AutonomyLevel; because: K | null } | null = null;
  for (const id of touched) {
    const def = classes.find((c) => c.id === id);
    const saved = levels && Object.hasOwn(levels, id) ? levels[id] : undefined;
    const level: AutonomyLevel = !def || def.locked || !isLevel(saved) ? 'ask' : saved;
    if (!result || rank(level) > rank(result.level)) result = { level, because: id };
  }
  return result ?? { level: 'ask', because: null };
}
