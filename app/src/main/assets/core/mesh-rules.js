// Pure mesh rules shared by the desktop node and embedded runtimes.
(function () {
  function portraitJson(answer) {
    if (typeof answer !== 'string') return null;
    const content = answer.trim();
    const fenced = content.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
    try { return JSON.parse(fenced ? fenced[1] : content); } catch (_) { return null; }
  }

  const rules = {
    majority(size) {
      return Math.floor(size / 2) + 1;
    },

    presentationPath(name) {
      return typeof name === 'string' && name.length <= 140 &&
        /^(?:(?:art|core)\/)?[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.(html|js|css|svg|png|jpg|jpeg|webp|woff2)$/.test(name);
    },

    presentationManifest(schema, version, files) {
      return schema === 1 && typeof version === 'string' && /^[a-zA-Z0-9_-]{1,48}$/.test(version) &&
        Array.isArray(files) && files.length <= 240 &&
        files.includes('index.html') && files.includes('agent.js') && files.includes('ui.js') &&
        version.toLowerCase() !== 'builtin' && new Set(files.map(name => String(name).toLowerCase())).size === files.length &&
        files.every(name => rules.presentationPath(name) &&
          !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(name.split('/').pop()));
    },

    presentationEntry(html, names) {
      if (typeof html !== 'string' || !html.includes('<script src="agent.js">') ||
          !html.includes('<meta charset="UTF-8">')) return false;
      const references = /\b(?:href|src)=["']([^"'#]+)["']/gi;
      let match;
      while ((match = references.exec(html)) !== null) {
        if (!names.includes(match[1])) return false;
      }
      return true;
    },

    portraitFrameIndices(count) {
      if (count < 1) return [];
      const size = Math.min(6, count);
      return Array.from({length:size}, (_, index) => size === 1 ? 0 : Math.round(index * (count - 1) / (size - 1)));
    },

    observedPortraitSelections(answer, count, frameCount) {
      const parsed = portraitJson(answer);
      if (!parsed || !Array.isArray(parsed.selections)) return [];
      const seen = new Set();
      const views = ['front','three_quarter','side','rear_oblique'];
      const results = [];
      for (let index = 0; index < parsed.selections.length; index++) {
        const row = parsed.selections[index];
        if (!row || !Number.isInteger(row.candidate) || row.candidate < 1 || row.candidate > count ||
            seen.has(row.candidate) || !Number.isInteger(row.frame) || row.frame < 1 || row.frame > frameCount ||
            !views.includes(row.view) || !rules.observedHeadBounds(row.box)) continue;
        if (results.some(prior => prior.frame === row.frame && prior.box.every((edge, i) => Math.abs(edge - row.box[i]) < 15))) continue;
        seen.add(row.candidate);
        results.push({candidate:row.candidate, frame:row.frame, view:row.view, box:row.box,
          body:Array.isArray(row.body) && row.body.length === 4 &&
            row.body.every(n => Number.isInteger(n) && n >= 0 && n <= 999) &&
            row.body[0] < row.body[2] && row.body[1] < row.body[3] &&
            row.body[0] <= row.box[0] && row.body[1] <= row.box[1] &&
            row.body[2] >= row.box[2] && row.body[3] >= row.box[3] ? row.body : undefined});
      }
      return results;
    },

    observedPortraitFormatError(answer, count, frameCount) {
      const parsed = portraitJson(answer);
      if (!parsed || !Array.isArray(parsed.selections)) return '顶层必须是对象 {"selections":[]}，不能只返回数组';
      if (parsed.selections.length && rules.observedPortraitSelections(answer,count,frameCount).length !== parsed.selections.length) {
        return '每一项必须有有效的 candidate、frame、view、box。无法确认的候选请省略';
      }
      return '';
    },

    canCheckAnonymousPortrait(row) {
      if (!row || row.kind !== 'person' || row.member_id || row.member_identity ||
          row.visible === false || ['left','rear'].includes(row.person_track) ||
          !Number.isFinite(row.confidence) || row.confidence < .8 || row.confidence > 1 ||
          !Number.isFinite(row.frame_offset_ms) || row.frame_offset_ms < 0) return false;
      const b = row.person_bbox_2d || row.bbox_2d;
      return Array.isArray(b) && b.length === 4 &&
        b.every(n => Number.isInteger(n) && n >= 0 && n <= 999) &&
        b[2] - b[0] >= 25 && b[3] - b[1] >= 25;
    },

    pendingPersonPlan(tracks, rows, at, pose, interrupted, camera, offeredImages = []) {
      const boxes=rows.map(row=>{
        if(!row||row.kind!=='person'||(row.visible===false&&row.person_track!=='left')||!Number.isFinite(row.confidence)||row.confidence<.65||row.confidence>1)return null;
        const b=row.person_bbox_2d||(!row.head_view&&row.bbox_2d);
        return Array.isArray(b)&&b.length===4&&b.every(n=>Number.isInteger(n)&&n>=0&&n<=999)&&b[2]-b[0]>=25&&b[3]-b[1]>=25?b:null;
      });
      const close=(a,b)=>{
        const [l,t,r,d]=a,[x,y,z,w]=b;
        const intersection=Math.max(0,Math.min(r,z)-Math.max(l,x))*Math.max(0,Math.min(d,w)-Math.max(t,y));
        const areaA=(r-l)*(d-t),areaB=(z-x)*(w-y);
        if(Math.min(areaA,areaB)/Math.max(areaA,areaB)<.36)return false;
        return intersection/Math.min(areaA,areaB)>=.32||Math.hypot(l+r-x-z,t+d-y-w)<=120;
      };
      const eligible=interrupted?[]:tracks.filter(track=>!track.closed&&track.camera===camera&&track.pose===pose&&at>=track.at&&at-track.at<=90000);
      const imageIds=new Set(offeredImages);
      const accepted=rows.map((row,i)=>{
        if(!boxes[i]||row.person_track==='left'||!imageIds.has(row.pending_person_id)||
          !Number.isFinite(row.pending_person_confidence)||row.pending_person_confidence<.95||
          row.pending_person_confidence>1||typeof row.pending_person_evidence!=='string'||
          row.pending_person_evidence.trim().length<8)return '';
        return tracks.some(t=>t.id===row.pending_person_id && at>=t.at && at-t.at<=86400000)?row.pending_person_id:'';
      });
      const candidates=boxes.map((b,i)=>b?(accepted[i]?[accepted[i]]:eligible.filter(track=>close(track.box,b)).map(track=>track.id)):[]);
      const counts={};
      for(const ids of candidates)for(const id of ids)counts[id]=(counts[id]||0)+1;
      const closed=interrupted?tracks.filter(track=>track.camera===camera).map(track=>track.id):
        eligible.filter(track=>(counts[track.id]||0)>1).map(track=>track.id);
      const matches=[];
      for(let i=0;i<rows.length;i++){
        const row=rows[i],ids=candidates[i];
        if(!boxes[i])continue;
        if(ids.length>1){closed.push(...ids);continue}
        if(ids.length===1&&counts[ids[0]]===1){
          if(row.person_track==='left')closed.push(ids[0]);
          else matches.push({index:i,id:ids[0],box:boxes[i]});
        }else if(!row.member_id&&row.person_track!=='left'&&!interrupted){
          matches.push({index:i,id:'',box:boxes[i]});
        }
      }
      return {matches,closed:Array.from(new Set(closed))};
    },

    anonymousPortraitCrop(bounds) {
      const [left,top,right,bottom] = bounds;
      const dx = Math.round((right-left)*1.15);
      const dy = Math.round((bottom-top)*.25);
      return [Math.max(0,left-dx), Math.max(0,top-dy), Math.min(999,right+dx), Math.min(999,bottom+dy)];
    },

    reviewObservedPortraits(answer, count) {
      const parsed = portraitJson(answer);
      const indices = rows => Array.isArray(rows)
        ? Array.from(new Set(rows.filter(id => Number.isInteger(id) && id >= 1 && id <= count))) : [];
      const accepted = indices(parsed && parsed.accepted);
      return {accepted, usable:indices(parsed && parsed.usable).filter(id => !accepted.includes(id)),
        distinct:indices(parsed && parsed.distinct)};
    },

    isSupplementalPortrait(media) {
      return !!media && media.portrait_role !== 'avatar' && (media.supplemental === true ||
        (media.supplemental === undefined && media.portrait_verified === true && /^portrait-/.test(media.id || '')));
    },

    portraitBodyBounds(body, head) {
      if (!Array.isArray(body) || body.length !== 4 || !body.every(n=>Number.isInteger(n) && n>=0 && n<=999)) return null;
      const [left,top,right,bottom] = body;
      const width=right-left,height=bottom-top;
      if(width<25||height<50||!Array.isArray(head)||head.length!==4||
         head[1]<top-25||head[3]>=bottom||head[2]<left||head[0]>right||height<1.5*(head[3]-head[1]))return null;
      return [Math.max(0,Math.min(left,head[0])-Math.round(width*.25)),Math.max(0,Math.min(top,head[1])-Math.round(height*.09)),
        Math.min(999,Math.max(right,head[2])+Math.round(width*.25)),Math.min(999,bottom+Math.round(height*.13))];
    },

    portraitPriority(view, verified) {
      return (verified ? 10 : 0) + Math.max(0,['rear_oblique','side','three_quarter','front'].indexOf(view));
    },

    canImproveObservedPortrait(row, profile, appearance, samples = []) {
      return !!row && row.kind === 'person' && row.visible !== false && row.person_track !== 'left' &&
        ['observed_head','continuous_visual_track','appearance_review','face'].includes(row.identity_basis) &&
        !!profile && (profile.status === 'observed' || (profile.status === 'family' && /^observed-/.test(profile.id || ''))) &&
        rules.observedHeadBounds(row.bbox_2d) && ['front','three_quarter','side','rear_oblique'].includes(row.head_view) &&
        !samples.some(photo=>photo.portrait_verified === true && photo.portrait_view === row.head_view) &&
        !(appearance && appearance.portrait_verified === true && appearance.portrait_view === row.head_view);
    },

    preferObservedAvatar(appearance, view) {
      if (!appearance) return true;
      if (appearance.portrait_manual === true || !/^(first$|portrait-)/.test(appearance.media_id || '')) return false;
      const previous = rules.portraitPriority(appearance.portrait_view, appearance.portrait_verified !== false);
      return rules.portraitPriority(view,true) > previous;
    },

    observedHeadBounds(bounds) {
      if (!Array.isArray(bounds) || bounds.length !== 4 ||
          !bounds.every(n => Number.isInteger(n) && n > 0 && n < 999)) return false;
      const left = bounds[0], top = bounds[1], right = bounds[2], bottom = bounds[3];
      if (right <= left || bottom <= top || Math.min(left, top, 999 - right, 999 - bottom) < 15) return false;
      // Camera clocks and logos are often in these corners. Wait for a clearer frame.
      return !((top < 55 || bottom > 944) && (left < 200 || right > 799));
    },

    householdContextPlan(text, devices, facts, histories) {
      const request = String(text || '').toLowerCase().replace(/[\s，。？！、]/g, '');
      const types = /空气净化器|净化器|空调|电视|投影仪|窗帘|加湿器|电风扇|风扇|照明|台灯|打印机|扫地机器人|洗衣机|冰箱|空气质量|温度|湿度/g;
      const available = Array.isArray(devices) ? devices : [];
      const matches = available.filter(device => {
        const id = String(device.did || device.id || '').toLowerCase();
        const name = String(device.name || '').toLowerCase().replace(/\s/g, '');
        if ((id.length > 3 && request.includes(id)) || (name.length > 1 && request.includes(name))) return true;
        return (name.match(types) || []).some(type => request.includes(type));
      });
      const ids = matches.length > 6 ? [] : matches.map(device => device.did || device.id);
      const people = {};
      Object.keys(histories || {}).forEach(id => {
        const history = histories[id];
        const all = history.records || [];
        const direct = [];
        let size = 0;
        for (let index = 0; index < all.length; index++) {
          const row = all[index];
          const bytes = JSON.stringify(row).length;
          if (direct.length >= 3 || size + bytes > 3600) break;
          direct.push(row); size += bytes;
        }
        people[id] = Object.assign({}, history, {records: direct, total_available: all.length,
          truncated: history.truncated || all.length > direct.length});
      });
      const confirmed = (Array.isArray(facts) ? facts : []).filter(row => {
        if (!row || typeof row.body !== 'string') return false;
        if (['助手摘要','家庭设定','voice-brief'].includes(row.title)) return true;
        const words = String(row.title || '').toLowerCase().match(/[\u3400-\u9fff]{2,}|[a-z0-9_-]{3,}/g) || [];
        return row.confirmed && words.some(word => request.includes(word));
      }).slice(0, 6).map(row => row.body.slice(0, 360));
      return {device_ids: ids, device_count: available.length, participant_histories: people,
        home_brief: confirmed.join('\n')};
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
