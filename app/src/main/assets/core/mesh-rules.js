// Pure mesh rules shared by the desktop node and embedded runtimes.
(function () {
  const rules = {
    majority(size) {
      return Math.floor(size / 2) + 1;
    },

    objectArchiveBudget() {
      return {steps: 25, submitAt: 22};
    },

    dashboardLayout(current, change) {
      if (!change || !/^[a-zA-Z0-9_-]{1,100}$/.test(change.room_id || '')) throw Error('房间标识无效');
      function ids(value) {
        if (!Array.isArray(value) || value.length > 500 ||
            value.some(id => typeof id !== 'string' || !id || id.length > 180)) throw Error('设备排布无效');
        return Array.from(new Set(value));
      }
      const rooms = Object.assign(Object.create(null), current && current.rooms || {});
      const layout = {order: ids(change.order), hidden: ids(change.hidden)};
      const extras = ids(change.extras === undefined ? (rooms[change.room_id] || {}).extras || [] : change.extras);
      if (extras.length) layout.extras = extras;
      rooms[change.room_id] = layout;
      return {rooms};
    },

    agentStageAllowed(stages, selected) {
      if (!Array.isArray(stages)) return false;
      return stages.indexOf(selected) !== -1 || (selected === 'task' &&
        (stages.indexOf('fast') !== -1 || stages.indexOf('deep') !== -1));
    },

    captureClipProblem(start, end, frames, now) {
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start ||
          end - start > 15000 || end < now - 45000 || end > now + 5000 ||
          !Array.isArray(frames) || frames.length < 1 || frames.length > 6) return 'clip';
      var latest = start - 1;
      for (var index = 0; index < frames.length; index++) {
        var frame = frames[index];
        if (!frame || !Number.isSafeInteger(frame.time) || frame.time <= latest || frame.time > end ||
            !Number.isSafeInteger(frame.size) || frame.size < 4 || frame.size > 550000) return 'frame';
        latest = frame.time;
      }
      return '';
    },

    syncRequest(id, members, outgoing, receivedCursor) {
      return {
        id,
        members,
        ops: outgoing.ops,
        cursor: receivedCursor,
        sentCursor: outgoing.cursor
      };
    },

    networkEnvironment(approved, current, repairing, decision, held) {
      const same = approved && current && approved.subnet === current.subnet &&
        (!approved.gateway || !current.gateway || approved.gateway === current.gateway) &&
        (!approved.ssid || !current.ssid || approved.ssid === current.ssid);
      if (current && (same || decision === 'change' || !approved && !held && !repairing && decision !== 'repair')) {
        return {phase: 'ready', approved: same ? approved : current, repairing: false};
      }
      const repair = repairing || decision === 'repair';
      return {phase: repair ? 'repair' : 'confirm', approved, repairing: repair};
    },

    invitation(invite, device, sender, issuer, now) {
      if (!invite || typeof invite.expires_at !== 'number' || invite.expires_at < now ||
          invite.approved_device && invite.approved_device !== device ||
          invite.used_by && (!invite.approved_device || invite.used_by !== device)) return 'invalid';
      if (!invite.approved_device) return 'quorum';
      return invite.issued_by === issuer && sender === device ? 'issuer' : 'wrong-issuer';
    },

    lease(old, ballot, now, running) {
      const {owner, token} = ballot;
      const owned = old && old.owner === owner && old.token === token;
      if (ballot.release) {
        return {reply: {released: true}, hold: owned ? null : old || null};
      }
      const granted = running && (!old || old.until < now || owned);
      return {
        reply: {granted},
        hold: granted ? {owner, token, until: now + 90000} : old || null
      };
    }
  };

  if (typeof module === 'object' && module.exports) {
    module.exports = rules;
  } else {
    globalThis.MeshRules = rules;
  }
}());
