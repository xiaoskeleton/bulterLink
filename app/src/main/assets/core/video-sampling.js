(function () {
  function samplingPlan(request, now) {
    if (request.mode === 'point') {
      const time = request.at_ms === 'current' ? now : request.at_ms;
      if (!Number.isSafeInteger(time) || time < 0) throw Error('取帧时间无效');
      return { mode:'point', limit:1, times:[time], current:request.at_ms === 'current' };
    }
    if (!['fixed', 'changes'].includes(request.mode)) throw Error('取帧方式无效');
    const {from_ms:start, to_ms:end, count:limit} = request;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start ||
        end - start > 30 * 60 * 1000) throw Error('取帧时间范围须在 30 分钟内');
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 12) throw Error('一次可读取 1 至 12 帧');
    const count = request.mode === 'changes' ? Math.min(24, limit * 3 + 1) : limit;
    const times = count === 1 ? [Math.round((start + end) / 2)] :
      Array.from({length:count}, (_,index) => start + Math.round(index * (end - start) / (count - 1)));
    return {mode:request.mode,limit,times:[...new Set(times)]};
  }

  function selectChanges(candidates, limit, score) {
    const rows = [];
    for (let i = 1; i < candidates.length; i++) {
      const previous = candidates[i-1], current = candidates[i];
      if (!previous.signature || !current.signature) continue;
      const change = score(previous.signature, current.signature);
      if (change > 0 && current.identity !== previous.identity) rows.push({...current, change});
    }
    return rows.sort((a,b)=>b.change-a.change||a.requested_at_ms-b.requested_at_ms).slice(0,limit)
      .sort((a,b)=>a.requested_at_ms-b.requested_at_ms);
  }

  const api = {samplingPlan, selectChanges};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.ButlerVideoSampling = api;
})();
