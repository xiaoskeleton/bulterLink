// A plain JavaScript entry point for Node and embedded JavaScript runtimes.
(function () {
  function VideoClipGate() {
    this.last = 0;
    this.previous = null;
    this.reset();
  }

  VideoClipGate.prototype.reset = function () {
    this.frames = [];
    this.start = 0;
    this.motion = 0;
    this.candidates = [];
    this.before = null;
  };

  VideoClipGate.prototype.push = function (frame, config, attention) {
    config = config || {};
    const time = frame.time;
    if (time <= this.last) return null;
    if (this.last && time - this.last > 2000) this.reset();

    const previous = this.previous;
    const threshold = config.changeThreshold == null ? .02 : config.changeThreshold;
    const maxDuration = Math.min(4000, Math.max(333, (config.clipSeconds == null ? 4 : config.clipSeconds) * 1000));
    this.last = time;
    this.previous = frame;
    const moving = frame.score >= threshold;

    if (!this.frames.length) {
      if (!moving) {
        this.candidates = [];
        this.before = null;
        return null;
      }
      if (!this.candidates.length && previous && previous.score < threshold && time - previous.time <= 500) {
        this.before = previous;
      }
      this.candidates.push(frame);
      if (this.candidates.length < 2) return null;

      this.frames = this.before && time - this.before.time <= maxDuration
        ? [this.before].concat(this.candidates)
        : this.candidates;
      this.start = this.frames[0].time;
      this.motion = time;
      this.candidates = [];
      this.before = null;
      return null;
    }

    const quietPeriod = Math.max(333, (config.settleSeconds == null ? 1 : config.settleSeconds) * 1000);
    if (moving) this.motion = time;
    const end = Math.min(time, this.start + maxDuration);
    if (time <= end) this.frames.push(frame);
    const endedByQuiet = time - this.motion >= quietPeriod;
    if (time - this.start < maxDuration && !endedByQuiet) return null;

    const clip = {
      frames: this.frames.filter(frame => frame.time <= end),
      start: this.start,
      end,
      threshold,
      endedByQuiet,
      reason: attention ? 'attention_visual_change' : 'visual_change'
    };
    this.reset();
    if (time > end && moving) this.candidates = [frame];
    return clip;
  };

  if (typeof module === 'object' && module.exports) {
    module.exports = VideoClipGate;
  } else {
    globalThis.VideoClipGate = VideoClipGate;
  }
}());
