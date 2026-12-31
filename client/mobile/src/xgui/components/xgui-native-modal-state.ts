// Native Modal windows live above the React view hierarchy. Full-screen global
// overlays temporarily suspend them without changing their owner's open state.
const owners = new Set<symbol>();
const listeners = new Set<() => void>();
export const nativeModalPresentation = {
  getSnapshot: () => owners.size > 0,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  suspend() {
    const owner = Symbol();
    const wasSuspended = owners.size > 0;
    owners.add(owner);
    if (!wasSuspended) listeners.forEach((listener) => listener());
    return () => {
      if (owners.delete(owner) && owners.size === 0)
        listeners.forEach((listener) => listener());
    };
  },
};
