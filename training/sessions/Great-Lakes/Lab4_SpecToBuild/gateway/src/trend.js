// In-memory trend history: one fixed-size ring buffer per tank (SPEC 9). Lost on restart.

export class RingBuffer {
  constructor(capacity) {
    if (!Number.isInteger(capacity) || capacity <= 0) throw new RangeError('capacity must be a positive integer');
    this.capacity = capacity;
    this.items = new Array(capacity);
    this.start = 0;
    this.size = 0;
  }

  push(item) {
    const end = (this.start + this.size) % this.capacity;
    this.items[end] = item;
    if (this.size < this.capacity) this.size += 1;
    else this.start = (this.start + 1) % this.capacity;
  }

  /** Oldest first. */
  toArray() {
    const out = new Array(this.size);
    for (let i = 0; i < this.size; i += 1) out[i] = this.items[(this.start + i) % this.capacity];
    return out;
  }
}

export class TrendStore {
  constructor(capacity) {
    this.capacity = capacity;
    this.buffers = [];
  }

  /** New, empty buffers for tanks 1..tankCount. */
  reset(tankCount) {
    this.buffers = Array.from({ length: tankCount }, () => new RingBuffer(this.capacity));
  }

  get tankCount() {
    return this.buffers.length;
  }

  /** samples[i] belongs to tank i + 1. */
  pushAll(samples) {
    samples.forEach((s, i) => this.buffers[i]?.push(s));
  }

  /** History of tank n (1-based), oldest first; empty for an unknown tank. */
  history(n) {
    return this.buffers[n - 1]?.toArray() ?? [];
  }
}
