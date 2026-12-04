// Tiny reactive layer over the synchronous SQLite reads: every local write or pulled change bumps a
// version; screens re-run their queries when it changes.
import { useMemo, useSyncExternalStore } from 'react';

let version = 0;
const listeners = new Set<() => void>();
const changedTables = new Set<string>();
let tableListeners = new Set<(tables: Set<string>) => void>();

export function bump(tables?: Iterable<string>) {
  version++;
  if (tables) for (const t of tables) changedTables.add(t);
  for (const l of listeners) l();
  if (changedTables.size) {
    const copy = new Set(changedTables);
    changedTables.clear();
    for (const l of tableListeners) l(copy);
  }
}

export function onTablesChanged(fn: (tables: Set<string>) => void) {
  tableListeners.add(fn);
  return () => { tableListeners.delete(fn); };
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useDataVersion = () => useSyncExternalStore(subscribe, () => version);

/** Runs a synchronous query, again whenever local data changes or deps change. */
export function useQuery<T>(fn: () => T, deps: unknown[] = []): T {
  const v = useDataVersion();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(fn, [v, ...deps]);
}

/** Minimal observable value (sync status, etc.). */
export function createStore<T>(initial: T) {
  let value = initial;
  const ls = new Set<() => void>();
  return {
    get: () => value,
    set(patch: Partial<T>) { value = { ...value, ...patch }; for (const l of ls) l(); },
    subscribe(l: () => void) { ls.add(l); return () => { ls.delete(l); }; },
    use(): T { return useSyncExternalStore(this.subscribe, () => value); },
  };
}
