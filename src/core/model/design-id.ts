import type { GridState } from './types';

/** A local note key is a UUID, never a path or a planet name from a save. */
export function isDesignId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

export function designIdFor(state: GridState): string {
  return state.designId ??= crypto.randomUUID();
}
