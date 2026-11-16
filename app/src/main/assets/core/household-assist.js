// Decisions shared by the capture and household adapters. Inputs are observations, never commands.
(function () {
  const minute = 60000;
  const day = 1440 * minute;
  const horizons = {
    urgent: {wait: 3 * minute, expires: 60 * minute},
    soon: {wait: 30 * minute, expires: day},
    later: {wait: 2 * day, expires: 21 * day}
  };

  function observation(state, signal, at, evidence) {
    const policy = Object.prototype.hasOwnProperty.call(horizons, signal.horizon) ? horizons[signal.horizon] : null;
    if (!policy || signal.direct !== true || !(signal.confidence >= 0.9 && signal.confidence <= 1)) return null;
    if (state && (state.status === 'dismissed' || state.last_at >= at)) return null;
    if (signal.state === 'resolved') {
      if (!state || ['completed', 'expired'].includes(state.status)) return null;
      return Object.assign({}, state, {status:'completed',last_at:at,evidence,completed_at:at});
    }
    if (signal.state !== 'observed') return null;
    if (state && ['notified','delivery_uncertain'].includes(state.status) && at < state.expires_at) return Object.assign({}, state, {last_at:at,evidence});
    if ((state && state.status) === 'watching' && at < state.expires_at) return Object.assign({}, state, {last_at:at,evidence});
    if ((state && state.status) === 'completed' && at - state.completed_at < policy.wait) return null;
    return Object.assign({}, state, {
      status: 'watching', horizon: signal.horizon, first_at: at, last_at: at, evidence,
      due_at: at + policy.wait, expires_at: at + policy.expires
    });
  }

  function canNotify(state, now) {
    return state.status === 'watching' && now >= state.due_at && now < state.expires_at &&
      (state.origin === 'speech' || (state.last_at > state.first_at &&
        state.last_at >= state.due_at && now - state.last_at <= 2 * minute));
  }

  function speaker(audio, visual, window) {
    if (!visual || window.overlap || window.replay || window.frames < 3 || window.duration_ms < 750 ||
        visual.visible !== true || visual.speaking !== true || visual.synchronized !== true || visual.unique !== true ||
        !visual.member_id || !Number.isFinite(visual.confidence) || visual.confidence < 0.97 || visual.confidence > 1 ||
        ((audio && audio.member_id) && audio.member_id !== visual.member_id)) return null;
    return {member_id: visual.member_id, learn: !(audio && audio.member_id) && window.duration_ms >= 1800};
  }

  function gesture(signal, previous, now) {
    if (!signal.member_id || !signal.target || !signal.source || signal.direct !== true || signal.staged !== true ||
        !(signal.confidence >= 0.96 && signal.confidence <= 1) ||
        !['light_on', 'light_off'].includes(signal.action)) return null;
    if ((previous && previous.blocked)) return null;
    if ((previous && previous.last_at) && now - previous.last_at < 30000) return null;
    return (previous && previous.confirmations) >= 2 ? 'execute' : 'confirm';
  }

  function gestureReply(signal, text, now) {
    const words = String(text || '').replace(/[，。！？、,.!?\s]/g, '');
    const explicit = signal.action === 'light_off' ? '确认关灯' : '确认开灯';
    if (words === explicit) return 'accept';
    if (!signal.prompted_at || now - signal.prompted_at > 15000) return null;
    if (/^(是|对|确认|是的|对的|没错|可以)$/.test(words)) return 'accept';
    if (/^(不是|不对|取消|不用|不要)$/.test(words)) return 'reject';
    return null;
  }

  function objectEntry(motion, event, previous) {
    if (motion.action !== 'carry_in' || motion.entry_from_outside !== true || motion.direct !== true ||
        motion.single_item !== true || !(motion.confidence >= 0.95 && motion.confidence <= 1) ||
        !event.event_key || !event.track_id || !Number.isFinite(event.at_ms) ||
        (previous && previous.at_ms <= event.at_ms)) return null;
    return {kind:'observed_entry', event_key:event.event_key, track_id:event.track_id,
      at_ms:event.at_ms, camera:event.camera, room:event.room, member_id:event.member_id};
  }

  const api = {observation, canNotify, speaker, gesture, gestureReply, objectEntry};
  if (typeof module !== 'undefined') module.exports = api;
  else this.HouseholdAssist = api;
}).call(this);
