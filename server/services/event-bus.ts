import type { StreamEvent } from "../../shared/domain";

type Listener = (event: StreamEvent) => void;

export class ItemEventBus {
  private readonly listeners = new Map<string, Set<Listener>>();

  subscribe(itemId: string, listener: Listener): () => void {
    let set = this.listeners.get(itemId);
    if (!set) {
      set = new Set();
      this.listeners.set(itemId, set);
    }
    set.add(listener);
    return () => {
      const current = this.listeners.get(itemId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.listeners.delete(itemId);
      }
    };
  }

  emit(event: StreamEvent): void {
    const set = this.listeners.get(event.itemId);
    if (!set) return;
    for (const fn of Array.from(set)) {
      fn(event);
    }
  }
}
