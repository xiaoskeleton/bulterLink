// A plain JavaScript entry point for Node and embedded JavaScript runtimes.
(function () {
  const QUICK_WINDOW_MS = 3000;

  // Space out peaks so a single burst of motion does not fill the sheet.
  function selectChangeFrames(frames) {
    if (frames.length <= 4) return frames.slice();
    const tail = frames[frames.length - 1];
    const ranked = frames.slice(0, -1).sort((a, b) => b.score - a.score || a.time - b.time);
    const peaks = [];
    for (let frame of ranked) {
      if (peaks.every(other => Math.abs(frame.time - other.time) >= 500)) peaks.push(frame);
      if (peaks.length === 3) break;
    }
    for (let frame of ranked) {
      if (peaks.length === 3) break;
      if (!peaks.includes(frame)) peaks.push(frame);
    }
    return peaks.sort((a, b) => a.time - b.time).concat(tail);
  }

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
    const quickCheck = config.quickCheck === true;
    if (quickCheck !== this.quickCheck || this.last && time - this.last > 2000) this.reset();
    this.quickCheck = quickCheck;

    const previous = this.previous;
    const threshold = config.changeThreshold == null ? .02 : config.changeThreshold;
    const maxDuration = Math.min(4000, Math.max(333, (config.clipSeconds == null ? 4 : config.clipSeconds) * 1000));
    this.last = time;
    this.previous = frame;
    const moving = frame.score >= threshold;

    if (quickCheck) {
      let quickClip = null;
      const quickEnd = this.start + QUICK_WINDOW_MS;
      const collecting = this.frames.length > 0;
      if (collecting && time <= quickEnd) this.frames.push(frame);
      if (collecting && time >= quickEnd) {
        quickClip = {
          frames: selectChangeFrames(this.frames),
          start: this.start,
          end: quickEnd,
          threshold,
          endedByQuiet: false,
          reason: 'event_change_check'
        };
        this.reset();
      }
      if (!this.frames.length && moving && (!collecting || time > quickEnd)) {
        this.start = time;
        this.frames = [frame];
      }
      return quickClip;
    }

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

  VideoClipGate.selectChangeFrames = selectChangeFrames;

  if (typeof module === 'object' && module.exports) {
    module.exports = VideoClipGate;
  } else {
    globalThis.VideoClipGate = VideoClipGate;
  }
}());
