// The owner wants every visitor to get the full motion, so the phone's "reduce motion" setting
// (on by default on many Android phones) is deliberately not followed. To respect it again,
// return window.matchMedia("(prefers-reduced-motion: reduce)").matches through useSyncExternalStore.
export function useReducedMotion() {
  return false;
}
