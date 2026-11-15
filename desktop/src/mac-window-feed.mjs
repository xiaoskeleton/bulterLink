import {spawn} from 'node:child_process';
import {createServer} from 'node:http';

const [binary, bundle, title, crop, rawPort = '18938', route = '/living-room.mjpg'] = process.argv.slice(2);
const port = Number(rawPort);
if (!binary || !bundle || !title || !crop || !Number.isInteger(port) || port < 1 || port > 65535 || !route.startsWith('/')) {
  throw Error('Usage: mac-window-feed CAPTURE_BINARY BUNDLE_ID WINDOW_TITLE X,Y,W,H [PORT] [PATH]');
}

const clients = new Set();
let capture;

function stop(worker) {
  clearTimeout(worker.deadline);
  if (worker.child.exitCode !== null || worker.child.signalCode !== null) return;
  worker.child.kill('SIGTERM');
  setTimeout(() => {
    if (worker.child.exitCode === null && worker.child.signalCode === null) worker.child.kill('SIGKILL');
  }, 1000).unref();
}

function endClients(worker) {
  if (capture !== worker) return;
  capture = undefined;
  stop(worker);
  for (const response of clients) response.end();
}

function start() {
  const child = spawn(binary, [bundle, title, crop], {stdio: ['ignore', 'pipe', 'pipe']});
  const worker = {child, buffer: Buffer.alloc(0), deadline: null};
  capture = worker;
  const refresh = () => {
    clearTimeout(worker.deadline);
    worker.deadline = setTimeout(() => endClients(worker), 7000);
  };
  refresh();
  child.stderr.on('data', chunk => process.stderr.write(chunk));
  child.on('error', error => {
    console.error(error.message);
    endClients(worker);
  });
  child.on('close', () => endClients(worker));
  child.stdout.on('data', chunk => {
    if (capture !== worker) return;
    worker.buffer = Buffer.concat([worker.buffer, chunk]);
    while (worker.buffer.length >= 4) {
      const size = worker.buffer.readUInt32BE();
      if (size < 4 || size > 600_000) {
        endClients(worker);
        return;
      }
      if (worker.buffer.length < size + 4) break;
      const jpeg = worker.buffer.subarray(4, size + 4);
      worker.buffer = worker.buffer.subarray(size + 4);
      refresh();
      const head = Buffer.from('--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ' + size + '\r\n\r\n');
      const part = Buffer.concat([head, jpeg, Buffer.from('\r\n')]);
      for (const response of clients) {
        if (!response.destroyed && response.writableLength < 750_000) response.write(part);
      }
    }
  });
}

const server = createServer((request, response) => {
  if (request.method !== 'GET' || request.url !== route) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, {
    'Content-Type': 'multipart/x-mixed-replace; boundary=frame',
    'Cache-Control': 'no-store'
  });
  clients.add(response);
  response.once('close', () => {
    clients.delete(response);
    if (!clients.size && capture) endClients(capture);
  });
  if (!capture) start();
});
server.listen(port, '127.0.0.1', () => console.log('http://127.0.0.1:' + port + route));

function shutdown() {
  if (capture) endClients(capture);
  server.close();
  server.closeAllConnections();
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
