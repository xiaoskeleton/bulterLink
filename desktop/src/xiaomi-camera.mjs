import {spawn} from 'node:child_process';
import {generateKeyPairSync} from 'node:crypto';
import {existsSync} from 'node:fs';
import {createServer, isIPv4} from 'node:net';
import path from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';

const binaryName = process.platform === 'win32' ? 'butlerlink-camera.exe' : 'butlerlink-camera';
const rawKey = (key, type) => key.export({format: 'der', type}).subarray(-32).toString('hex');

function freePort() {
  return new Promise((resolve, reject) => {
    const socket = createServer();
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', () => {
      const port = socket.address().port;
      socket.close(error => error ? reject(error) : resolve(port));
    });
  });
}

export class XiaomiCameraEngine {
  constructor(node) { this.node = node; }

  get binary() { return path.join(this.node.project, 'desktop', 'vendor', 'xiaomi-camera', binaryName); }
  available() { return existsSync(this.binary) && this.node.xiaomi.configured(); }

  async start() {
    if (this.runtime?.active) return this.runtime;
    if (this.starting) return this.starting;
    if (!existsSync(this.binary)) throw Error('当前发行包未安装小米取流内核');
    this.starting = this.launch();
    try { return await this.starting; } finally { this.starting = null; }
  }

  async launch() {
    const api = await freePort();
    let rtsp;
    do { rtsp = await freePort(); } while (rtsp === api);
    const settings = JSON.stringify({api: {listen: `127.0.0.1:${api}`}, rtsp: {listen: `127.0.0.1:${rtsp}`}});
    const child = spawn(this.binary, ['-config', settings], {windowsHide: true, stdio: ['pipe', 'ignore', 'ignore']});
    const runtime = {child, active: false, api: `http://127.0.0.1:${api}`, rtsp: `rtsp://127.0.0.1:${rtsp}`};
    child.stdin.on('error', () => {});
    const exited = () => { runtime.active = false; if (this.runtime === runtime) this.runtime = null; };
    child.once('error', exited);
    child.once('exit', exited);
    for (let i = 0; i < 20; i++) {
      if (child.exitCode !== null || !child.pid) break;
      try {
        const response = await fetch(runtime.api + '/api/streams', {signal: AbortSignal.timeout(500)});
        if (response.ok) { runtime.active = true; this.runtime = runtime; return runtime; }
      } catch {}
      await wait(150);
    }
    child.kill();
    throw Error('小米取流内核启动失败');
  }

  async open(source) {
    const xiaomi = this.node.xiaomi;
    const device = xiaomi.raw(source.xiaomiDid);
    const host = device.localip;
    if (!isIPv4(host) || !/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host))
      throw Error('米家尚未提供摄像头的家庭局域网地址');
    const {publicKey, privateKey} = generateKeyPairSync('x25519');
    const pub = rawKey(publicKey, 'spki');
    const {result} = await xiaomi.request('/v2/device/miss_get_vendor', {
      did: String(device.did), app_pubkey: pub, support_vendors: 'TUTK_CS2_MTP'
    });
    const vendor = {1: 'tutk', 4: 'cs2'}[result?.vendor?.vendor];
    if (!vendor || !result.public_key || !result.sign) throw Error('该摄像头的视频协议暂不可用');
    const payload = new URL(`xiaomi://${host}`);
    for (const [key, value] of Object.entries({model: device.model, vendor, client_public: pub,
      client_private: rawKey(privateKey, 'pkcs8'), device_public: result.public_key, sign: result.sign}))
      payload.searchParams.set(key, value);
    if (vendor === 'tutk') {
      const uid = result.vendor.vendor_params?.p2p_id;
      if (!uid) throw Error('米家未返回摄像头连接标识');
      payload.searchParams.set('uid', uid);
    }
    const runtime = await this.start();
    const query = new URLSearchParams({name: source.id, src: payload.href});
    const response = await fetch(`${runtime.api}/api/streams?${query}`, {method: 'PATCH', signal: AbortSignal.timeout(5000)});
    if (!response.ok) throw Error('小米取流内核拒绝建立相机会话');
    return `${runtime.rtsp}/${source.id}`;
  }

  async release(id) {
    if (!this.runtime?.active) return;
    const query = new URLSearchParams({src: id});
    await fetch(`${this.runtime.api}/api/streams?${query}`, {
      method: 'DELETE', signal: AbortSignal.timeout(1500)
    }).catch(() => {});
  }

  async stop() {
    await this.starting?.catch(() => {});
    this.runtime?.child.stdin.end();
    this.runtime = null;
  }
}
