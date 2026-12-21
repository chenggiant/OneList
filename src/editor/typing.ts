export const TYPING_IDLE_MS = 700

type TypingOptions = {
  now?: () => number
  makeId?: () => string
}

export class TypingGroupTracker {
  private group: string | null = null
  private key = ''
  private lastAt = 0
  private readonly now: () => number
  private readonly makeId: () => string

  constructor(options: TypingOptions = {}) {
    this.now = options.now ?? (() => performance.now())
    this.makeId = options.makeId ?? (() => 'typing-' + crypto.randomUUID())
  }

  next(nodeId: string, field: 'text' | 'note') {
    const now = this.now()
    const key = `${nodeId}:${field}`
    if (this.group && this.key === key && now - this.lastAt <= TYPING_IDLE_MS) {
      this.lastAt = now
      return this.group
    }
    this.group = this.makeId()
    this.key = key
    this.lastAt = now
    return this.group
  }

  boundary() {
    this.group = null
    this.key = ''
    this.lastAt = 0
  }
}
