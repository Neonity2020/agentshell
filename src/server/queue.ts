import type { QueuedEntry, QueuedMessage } from '../shared/protocol'

/**
 * User messages that arrived while a turn was running, for one session (Spec §9.1).
 * Steers cut in before the next step; follow-ups wait until the turn ends. Mutators leave the projection to
 * the caller, because every queue change is broadcast together with the state it produces.
 */
export class TurnQueue {
  private entries: QueuedEntry[] = []
  private steers = new Set<string>()
  private queuedView: QueuedMessage[] = []
  private followupView: QueuedMessage[] = []

  get length() {
    return this.entries.length
  }

  /** Messages waiting to cut in, as the state snapshot shows them. */
  get queued(): QueuedMessage[] {
    return this.queuedView
  }

  /** Messages that will run after the turn, as the state snapshot shows them. */
  get followups(): QueuedMessage[] {
    return this.followupView
  }

  /** The same follow-ups with their images, for handing them to the next turn. */
  get waiting(): QueuedEntry[] {
    return this.entries.filter((entry) => !this.steers.has(entry.queueId))
  }

  get first(): QueuedEntry | undefined {
    return this.entries[0]
  }

  push(entry: QueuedEntry, steer: boolean) {
    this.entries.push(entry)
    if (steer) this.steers.add(entry.queueId)
  }

  remove(queueId: string) {
    const index = this.entries.findIndex((entry) => entry.queueId === queueId)
    if (index < 0) return false
    this.entries.splice(index, 1)
    this.steers.delete(queueId)
    return true
  }

  /** Drops the entry a dispatched turn just consumed. */
  shift() {
    const entry = this.entries.shift()
    if (entry) this.steers.delete(entry.queueId)
    return entry
  }

  peekSteers() {
    return this.steers.size ? this.entries.filter((entry) => this.steers.has(entry.queueId)) : []
  }

  /** Steers for the next step; follow-ups stay queued and lose nothing. */
  takeSteers() {
    if (!this.steers.size) return []
    const selected = this.peekSteers()
    this.entries.splice(0, this.entries.length, ...this.waiting)
    this.steers.clear()
    return selected
  }

  /** Demotes every steer to a follow-up, as a finished or failed turn does. */
  clearSteers() {
    this.steers.clear()
  }

  /** Hands every entry back to the user, as an interrupted turn does. */
  drain() {
    this.steers.clear()
    return this.entries.splice(0)
  }

  project() {
    this.queuedView = []
    this.followupView = []
    for (const { queueId, text, images, at } of this.entries) {
      const target = this.steers.has(queueId) ? this.queuedView : this.followupView
      target.push({ queueId, text, images: images.length, at })
    }
  }
}
