/**
 * Chooses how many chunks to send in parallel. It measures throughput over short windows, doubles the number of
 * connections while that pays off (a gain of at least 10 %), then probes +1 and -1 around the best value and
 * reverts a step that did not help. An error halves the number of connections.
 */
export class AdaptiveConcurrency {
  private level: number
  private best: number
  private bestThroughput = 0
  private phase: 'ramp' | 'up' | 'down' = 'ramp'
  private windowStart = 0
  private windowBytes = 0
  private windowChunks = 0
  private settledAt = 0

  constructor(private readonly maximum: number, private readonly now: () => number = () => performance.now()) {
    this.level = 1
    this.best = 1
  }

  get current() {
    return this.level
  }

  /** Records a finished chunk and, at the end of a measuring window, may change the target. */
  recordChunk(bytes: number) {
    const time = this.now()
    if (this.windowStart === 0) this.windowStart = time
    this.windowBytes += bytes
    this.windowChunks += 1
    const elapsed = time - this.windowStart
    // A window needs one chunk per connection and at least two seconds, so slow starts do not skew the estimate.
    if (this.windowChunks < this.level || elapsed < 2000 || time < this.settledAt) return
    const throughput = this.windowBytes / (elapsed / 1000)
    this.windowStart = time
    this.windowBytes = 0
    this.windowChunks = 0
    this.decide(throughput)
  }

  /** Halves the connections after an error and restarts probing from there. */
  recordError() {
    this.level = Math.max(1, Math.floor(this.level / 2))
    this.best = this.level
    this.bestThroughput = 0
    this.phase = 'up'
    this.restartWindow()
  }

  private decide(throughput: number) {
    const improved = this.bestThroughput === 0 || throughput >= this.bestThroughput * 1.1
    if (improved) {
      this.best = this.level
      this.bestThroughput = throughput
      if (this.phase === 'ramp') this.level = Math.min(this.maximum, this.level * 2)
      else if (this.phase === 'up') this.level = Math.min(this.maximum, this.level + 1)
      else this.level = Math.max(1, this.level - 1)
    } else if (this.phase === 'ramp') {
      this.level = this.best
      this.phase = 'up'
    } else if (this.phase === 'up') {
      this.level = Math.max(1, this.best - 1)
      this.phase = 'down'
    } else {
      this.level = this.best
      this.phase = 'up'
    }
    if (this.level === this.best && this.phase !== 'ramp') this.bestThroughput *= 0.98
    this.restartWindow()
  }

  private restartWindow() {
    this.windowStart = 0
    this.windowBytes = 0
    this.windowChunks = 0
    // Let in-flight chunks from the previous level drain before measuring the new one.
    this.settledAt = this.now() + 1000
  }
}
