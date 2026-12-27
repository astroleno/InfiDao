// A deliberate rest gives the reader a little longer on the current line.
// Recovery runs on the same bounded, playing-only clock as the text.
const CRUISE_PX_PER_SECOND = 12;
const RESUME_PX_PER_SECOND = 8;
const RECOVERY_MS = 8000;

/** Keep the reading position continuous when native scrollTop rounds writes.
 * Layout stays native; the caller applies only the unrepresented remainder. */
export class StreamScrollMotion {
  private logical: number;
  private physical: number;
  private previousTime: number | undefined;
  private recoveryMs = RECOVERY_MS;

  constructor(top = 0) {
    this.logical = top;
    this.physical = top;
  }

  position(actual: number) {
    return this.logical + actual - this.physical;
  }

  reset(logical: number, physical = logical) {
    this.logical = logical;
    this.physical = physical;
    this.previousTime = undefined;
    this.recoveryMs = RECOVERY_MS;
  }

  easeBackIn() {
    // Repeated rereads restart one curve. They never compound the slowdown.
    this.recoveryMs = 0;
  }

  get pixelsPerSecond() {
    if (this.recoveryMs >= RECOVERY_MS) return CRUISE_PX_PER_SECOND;
    const t = this.recoveryMs / RECOVERY_MS;
    return RESUME_PX_PER_SECOND + (CRUISE_PX_PER_SECOND - RESUME_PX_PER_SECOND) * t * t * (3 - 2 * t);
  }

  frame(actual: number, time: number, playing: boolean, maximum: number) {
    this.logical = this.position(actual);
    if (playing && this.previousTime !== undefined && this.logical < maximum) {
      const elapsed = Math.max(0, Math.min(48, time - this.previousTime));
      const from = this.pixelsPerSecond;
      this.recoveryMs = Math.min(RECOVERY_MS, this.recoveryMs + elapsed);
      this.logical += elapsed * (from + this.pixelsPerSecond) / 2000;
    }
    this.logical = Math.max(0, Math.min(Math.max(0, maximum), this.logical));
    this.physical = actual;
    this.previousTime = playing ? time : undefined;
    return this.logical;
  }

  applied(actual: number) {
    this.physical = actual;
    return this.logical - actual;
  }
}

/** Manual travel may outrun the ink reveal. Automatic flow and saved-position
 * jumps never opt in; a short hold joins wheel/touch inertia across frames. */
export class StreamManualScroll {
  private previousTop = 0;
  private previousTime: number | undefined;
  private inputUntil = -Infinity;
  private fastUntil = -Infinity;
  private peakTop = 0;
  movedBack = false;

  input(top: number, time: number) {
    if (time > this.inputUntil) { this.peakTop = this.previousTop = top; this.previousTime = time; }
    this.inputUntil = time + 1200;
  }

  sample(top: number, time: number, height: number) {
    this.movedBack = false;
    const previousTop = this.previousTop, previousTime = this.previousTime;
    this.previousTop = top; this.previousTime = time;
    if (previousTime === undefined || time > this.inputUntil || time < previousTime) {
      this.peakTop = top;
      this.fastUntil = -Infinity;
      return false;
    }
    // Measure actual reverse travel across an input burst, not a wheel sign
    // or a few pixels of trackpad noise. Ignore overscroll above the start.
    this.peakTop = Math.max(this.peakTop, top);
    if (this.peakTop - Math.max(0, top) >= 48) {
      this.movedBack = true;
      this.peakTop = top;
    }
    const elapsed = Math.max(8, time - previousTime);
    if (Math.abs(top - previousTop) >= Math.max(700, height) * elapsed / 1000) this.fastUntil = time + 180;
    return time <= this.fastUntil;
  }

  reset() {
    this.movedBack = false;
    this.previousTime = undefined;
    this.inputUntil = this.fastUntil = -Infinity;
  }
}
