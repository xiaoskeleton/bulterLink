// Pure mesh rules shared by the desktop node and embedded runtimes.
(function () {
  const rules = {
    majority(size) {
      return Math.floor(size / 2) + 1;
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
      const same = approved && current && approved.transport === current.transport &&
        approved.subnet === current.subnet && approved.gateway === current.gateway &&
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
