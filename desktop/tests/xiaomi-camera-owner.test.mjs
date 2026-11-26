import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import rules from '../../app/src/main/assets/core/mesh-rules.js';
import {previewSource} from '../src/preview-stream.mjs';

test('Xiaomi camera ownership follows processing eligibility and fails over', () => {
  const source = {id: 'xiaomi-camera-123', processorNode: 'windows'};
  const node = (id, resources, status = {}) => ({id, online: true, resources, ...status});
  const capable = {xiaomi_camera_ingest: 1, service_running: true};
  const windows = node('windows', capable);
  const mac = node('mac', capable);
  const viewer = node('iphone', {preview_stream: 1});
  const remote = node('remote', capable, {connection_transport: 'internet'});

  assert.equal(rules.xiaomiCameraOwner(source, [remote, viewer, mac, windows]), 'windows');
  assert.equal(rules.xiaomiCameraOwner(source, [remote, viewer, mac, {...windows, online: false}]), 'mac');
  assert.equal(rules.xiaomiCameraOwner(source, [viewer, remote, node('mac', {...capable, service_running: false})]), '');
  assert.equal(rules.xiaomiCameraOwner({id: source.id}, [mac, windows]),
    rules.xiaomiCameraOwner({id: source.id}, [windows, mac, viewer]));
});

test('Xiaomi preview follows the new owner even if a stale local feed remains', () => {
  const source = {id: 'xiaomi-camera-123', xiaomiDid: '123'};
  const targets = [];
  let owner = 'desktop';
  const node = {
    id: 'previous-owner',
    enrollment: {isInternetClient: () => false},
    inputs: {source: () => source, ownerId: () => owner, feeds: new Map([[source.id, {}]])},
    mesh: {peer(id) { targets.push(id); return {resources: {preview_stream: 1}}; }}
  };

  previewSource(node, source.id);
  owner = 'mac';
  previewSource(node, source.id);
  assert.deepEqual(targets, ['desktop', 'mac']);
});
