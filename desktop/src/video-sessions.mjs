import {createHash} from 'node:crypto';
import rules from '../../app/src/main/assets/core/mesh-rules.js';

export class VideoSessions {
  heads = new Map();
  clips = new Map();
  unavailable = new Map();
  cold = new Map();

  prepare(request, payload, endpoint, token, estimate, now = Date.now()) {
    if (request.model !== 'qwen3.8-omni-flash') return null;
    const route = endpoint + '|' + createHash('sha256').update(token).digest('hex');
    if (this.unavailable.get(route) > now) return null;
    const original = payload._video_association_source;
    const context = JSON.parse(payload._media?.videoContext ?? payload._media?.video_context ?? '{}');
    const source = rules.videoSessionSource(context, request);
    const key = source ? route + '|' + source.camera : null;
    const clip = original ? this.clips.get(original) : null;
    const previous = original ? (clip?.route === route ? clip.head : null) : this.heads.get(key);
    const mode = original ? 'association' : 'continue';
    const media = source?.media || previous?.source.media || '';
    const cacheKey = route + '|' + media + '|' + mode;
    const blocked = this.cold.get(cacheKey) > now;
    if (blocked && !original && this.cold.get(route + '|' + media + '|association') > now) return null;
    const plan = rules.videoSessionPlan(request, source, previous, Boolean(original), now, estimate, blocked);
    return plan ? {plan, route, key, source, previous, cacheKey} : null;
  }

  finish(attempt, raw, callId, now = Date.now()) {
    const reply = rules.videoSessionReply(raw);
    if (rules.videoSessionCachePoor(attempt.plan, reply.usage)) this.remember(this.cold, attempt.cacheKey, now + 15 * 60 * 1000);
    if (attempt.source) {
      const head = rules.videoSessionHead(attempt.plan, reply, attempt.source, now);
      const current = this.heads.get(attempt.key);
      if (head) {
        if (!current || head.source.time >= current.source.time) this.remember(this.heads, attempt.key, head);
        this.remember(this.clips, callId, {route:attempt.route, head, key:attempt.key});
      } else if (current && current.source.time <= attempt.source.time) {
        this.heads.delete(attempt.key);
      }
    }
    return reply;
  }

  rejected(attempt, error, now = Date.now()) {
    if (!rules.videoSessionRejected(error.message)) return false;
    if (attempt.key && this.heads.get(attempt.key) === attempt.previous) this.heads.delete(attempt.key);
    if (attempt.plan.mode === 'start' || /HTTP (405|501)\b/.test(error.message)) {
      this.remember(this.unavailable, attempt.route, now + 30 * 60 * 1000);
    }
    return true;
  }

  abandon(callId) {
    const clip=this.clips.get(callId);
    this.clips.delete(callId);
    if(clip&&this.heads.get(clip.key)===clip.head)this.heads.delete(clip.key);
  }

  remember(map, key, value) {
    map.delete(key);
    map.set(key, value);
    if (map.size > 64) map.delete(map.keys().next().value);
  }
}
