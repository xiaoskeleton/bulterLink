import test from 'node:test';import assert from 'node:assert/strict';import {speakerMatchThreshold,acceptsSpeaker,suggestsSpeaker}from'../src/speaker-match.mjs';
test('global speaker identity threshold is .60, configurable, and preserves member separation',()=>{assert.equal(speakerMatchThreshold(),.60);assert.equal(speakerMatchThreshold({speakerMatchThreshold:.7}),.7);assert.equal(speakerMatchThreshold({speakerMatchThreshold:'invalid'}),.60);assert(acceptsSpeaker(.62,null,.60));assert(!acceptsSpeaker(.59,null,.60));assert(!acceptsSpeaker(.64,.62,.60));assert(!acceptsSpeaker(.62,null,.65))});

test('a weak speaker match can be suggested with corroboration but does not confirm identity',()=>{
 assert(suggestsSpeaker(.39,.12,3));
 assert(!acceptsSpeaker(.39,.12,.60));
 assert(suggestsSpeaker(.39,.12,1));
 assert(!suggestsSpeaker(.39,.19,1));
 assert(suggestsSpeaker(.374,.22,1,1.62));
 assert(!suggestsSpeaker(.374,.25,1,1.62));
 assert(!suggestsSpeaker(.374,.22,1,1.0));
 assert(!suggestsSpeaker(.39,.25,3));
 assert(!suggestsSpeaker(.39,undefined,3));
});
