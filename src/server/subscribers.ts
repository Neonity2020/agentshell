import type { WireEvent } from '../shared/protocol'

export const RING_MAX = 2000

/**
 * The live fan-out of one session plus the ring that lets a reconnecting stream resume without a snapshot
 * (Spec §9.1). Listeners receive every broadcast event, and a bare signal when the session closes.
 */
export class Subscribers {
  private readonly listeners = new Set<(event?: WireEvent) => void>()
  private readonly ring: WireEvent[] = []

  /** Registers a stream and returns the call that releases it. */
  add(listener: (event?: WireEvent) => void) {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** The oldest event still replayable, or undefined while the ring is empty. */
  get oldest(): WireEvent | undefined {
    return this.ring[0]
  }

  since(after: number) {
    return this.ring.filter((event) => event.seq > after)
  }

  publish(event: WireEvent) {
    this.ring.push(event)
    if (this.ring.length > RING_MAX) this.ring.shift()
    for (const listener of this.listeners) listener(event)
  }

  /** Releases every waiting stream without an event. */
  end() {
    for (const listener of this.listeners) listener()
  }
}
