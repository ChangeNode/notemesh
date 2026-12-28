/**
 * One instance per server process, kept on globalThis under `key` so it
 * survives a module being loaded again: dev HMR, and tests that reset modules
 * but mean to keep (or explicitly delete) the instance.
 */
export function processSingleton<T>(key: string, make: () => T): T {
  const g = globalThis as Record<string, unknown>;
  if (g[key] === undefined) g[key] = make();
  return g[key] as T;
}
