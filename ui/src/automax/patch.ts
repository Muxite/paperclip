// automax patch flag, import-free so lib/utils and lib/timeAgo can use it without a cycle.
export function automaxPatch(): boolean {
  return import.meta.env.MODE !== "test" || (globalThis as { __AUTOMAX_PATCH__?: boolean }).__AUTOMAX_PATCH__ === true;
}
