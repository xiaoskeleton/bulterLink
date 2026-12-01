/* Shared whole-home video intake and batching policy. Media remains in the platform store. */
(function () {
  const DEFAULT_LIMIT = 15;
  const MAX_BATCH_IMAGES = 20;
  const DEFAULT_INTERVAL = 20 * 60 * 1000;
  const WINDOW_WAIT = 30 * 1000;
  const EVENT_CHANGE_WAIT = 3000;
  const MIN_REVIEW_INTERVAL = 5 * 60 * 1000;
  const WIDTH = 64;
  const HEIGHT = 36;

  function isEventChange(group) {
    return group.representative.window?.reason === 'event_change_check';
  }

  function similarPreview(first, second) {
    if (!first || !second || first.length !== WIDTH * HEIGHT || second.length !== first.length) return false;
    let total = 0;
    for (let top = 0; top < HEIGHT; top += 6) {
      for (let left = 0; left < WIDTH; left += 8) {
        let region = 0;
        for (let y = top; y < top + 6; y++) {
          for (let x = left; x < left + 8; x++) {
            const position = y * WIDTH + x;
            region += Math.abs(first[position] - second[position]);
          }
        }
        if (region > 48 * 9) return false;
        total += region;
      }
    }
    return total <= first.length * 3;
  }

  function compareFrames(first, second) {
    return first.at - second.at || first.camera.localeCompare(second.camera) || first.id.localeCompare(second.id);
  }

  function occurrence(frame) {
    return { id: frame.id, at: frame.at, original: frame.original, before: frame.before ?? null, after: frame.after ?? null };
  }

  class HomeVideoBatch {
    constructor(saved, settings = {}) {
      this.limit = Number.isSafeInteger(settings.limit) && settings.limit > 0 ? Math.min(settings.limit, MAX_BATCH_IMAGES) : DEFAULT_LIMIT;
      this.interval = Number.isFinite(settings.interval) && settings.interval > 0 ? settings.interval : DEFAULT_INTERVAL;
      this.groups = saved?.groups || [];
      this.interrupts = saved?.interrupts || [];
      this.openedAt = saved?.openedAt ?? null;
      this.pending = saved?.pending || null;
      this.pendingGroups = saved?.pendingGroups || [];
      this.pendingOpenedAt = saved?.pendingOpenedAt ?? null;
      this.lastReviewStartedAt = saved?.lastReviewStartedAt ?? this.pending?.at ?? null;
      for(const group of this.groups)group.receivedAt ??= this.openedAt ?? group.representative.at;
      for(const group of this.pendingGroups)group.receivedAt ??= this.pendingOpenedAt ?? group.representative.at;
      if (this.pending?.frames.length > this.limit && !this.pending.localEvidence) {
        const kept = new Set(this.pending.frames.slice(0, this.limit).map(frame => frame.id));
        this.groups = [...this.pendingGroups.filter(group => !kept.has(group.representative.id)), ...this.groups];
        this.openedAt = Math.min(this.openedAt ?? Infinity, this.pendingOpenedAt ?? this.pending.at);
        this.pendingGroups = this.pendingGroups.filter(group => kept.has(group.representative.id));
        this.pending = {...this.pending, frames: this.pending.frames.slice(0, this.limit)};
      }
    }

    add(frame, receivedAt = frame.at) {
      if (!frame.id || !frame.camera || !Number.isFinite(frame.at) || !frame.original) return false;
      if (this.groups.some(group => group.occurrences.some(row => row.id === frame.id)) ||
          this.pending?.frames.some(group => group.occurrences.some(row => row.id === frame.id))) return false;
      const match = !frame.window && this.groups.find(group =>
        !group.representative.window && group.representative.camera === frame.camera &&
        group.representative.pose === frame.pose &&
        similarPreview(group.representative.signature, frame.signature));
      if (match) {
        match.occurrences.push(occurrence(frame));
        if (compareFrames(frame, match.representative) < 0) match.representative = frame;
      }
      else this.groups.push({ representative: frame, occurrences: [occurrence(frame)], receivedAt });
      this.openedAt ??= receivedAt;
      return true;
    }

    trigger(signal) {
      if (!signal.id || !['critical', 'review', 'user'].includes(signal.kind) ||
          this.interrupts.some(row => row.id === signal.id) || this.pending?.signals.some(row => row.id === signal.id)) return;
      if (signal.kind !== 'user' || this.groups.length || this.pending) this.interrupts.push(signal);
    }

    ready(now, interval = this.interval) {
      if (this.pending) return null;
      const urgent = this.interrupts.find(signal => signal.kind !== 'user');
      if (urgent) return urgent.kind;
      if (!this.groups.length) return null;
      if (this.interrupts.some(signal => signal.kind === 'user')) return 'user';
      if (this.groups.length >= this.limit) return 'capacity';
      if(now-this.openedAt>=interval)return 'interval';
      if (this.groups.some(group => isEventChange(group) &&
          (group.representative.waiting_for_agent || now - group.receivedAt >= EVENT_CHANGE_WAIT))) return 'event_change';
      const lastWindowAt=this.groups.reduce((last,group)=>group.representative.window?Math.max(last,group.receivedAt):last,-Infinity);
      return Number.isFinite(lastWindowAt)&&now-lastWindowAt>=WINDOW_WAIT?'window_wait':null;
    }

    claim(id, now, interval = this.interval) {
      const reason = this.ready(now, interval);
      if (!reason) return null;
      this.groups.sort((a, b) => compareFrames(a.representative, b.representative));
      const selected = this.groups.splice(0, this.limit);
      this.groups = this.groups.filter(group => {
        if (!isEventChange(group)) return true;
        selected.push(group);
        return false;
      });
      const frames = selected.map(group => {
        const { signature, ...picture } = group.representative;
        return { ...picture, occurrences: group.occurrences.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id)) };
      });
      const pictureCount = selected.reduce((count, group) =>
        count + (isEventChange(group) ? group.representative.tiles?.length || 1 : 1), 0);
      const localEvidence = pictureCount > this.limit;
      this.pending = { id, reason, at: now, frames, signals: this.interrupts, ...(localEvidence ? { localEvidence } : {}) };
      this.pendingGroups = selected;
      this.pendingOpenedAt = this.openedAt;
      this.interrupts = [];
      this.openedAt=this.groups.length?this.groups.reduce((oldest,group)=>Math.min(oldest,group.receivedAt),Infinity):null;
      return this.pending;
    }

    startReview(id, now) {
      if (this.lastReviewStartedAt !== null && now - this.lastReviewStartedAt < MIN_REVIEW_INTERVAL) return null;
      const batch = this.pending || this.claim(id, now);
      if (batch) this.lastReviewStartedAt = now;
      return batch;
    }

    complete(id) {
      if (this.pending?.id !== id) return false;
      this.pending = null;
      this.pendingGroups = [];
      this.pendingOpenedAt = null;
      return true;
    }

    requeue(id) {
      if (this.pending?.id !== id) return false;
      const newer = this.groups;
      this.groups = this.pendingGroups;
      if (this.pendingOpenedAt !== null) this.openedAt = Math.min(this.openedAt ?? Infinity, this.pendingOpenedAt);
      this.interrupts = [...this.pending.signals, ...this.interrupts];
      this.complete(id);
      for (const group of newer) {
        for (const row of group.occurrences) this.add({ ...group.representative, ...row },group.receivedAt);
      }
      return true;
    }

    snapshot() {
      return { groups: this.groups, interrupts: this.interrupts, openedAt: this.openedAt, pending: this.pending,
        pendingGroups: this.pendingGroups, pendingOpenedAt: this.pendingOpenedAt, lastReviewStartedAt: this.lastReviewStartedAt };
    }
  }

  const api = { HomeVideoBatch, similarPreview, DEFAULT_LIMIT, DEFAULT_INTERVAL };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.ButlerHomeVideoBatch = api;
})();
