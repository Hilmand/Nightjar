'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { once } = require('node:events');
const { createDecoyServer } = require('../index');
const { encodeBsonDocument } = require('../lib/protocol');

function commandFrame(command, requestId) {
  const bson = encodeBsonDocument({ [command]: 1, $db: 'admin' });
  const frame = Buffer.alloc(21 + bson.length);
  frame.writeInt32LE(frame.length, 0);
  frame.writeInt32LE(requestId, 4);
  frame.writeInt32LE(0, 8);
  frame.writeInt32LE(2013, 12);
  frame.writeUInt32LE(0, 16);
  frame[20] = 0;
  bson.copy(frame, 21);
  return frame;
}

function readFrame(socket) {
  return new Promise((resolve, reject) => {
    let buffered = Buffer.alloc(0);
    const cleanup = () => {
      socket.off('data', onData);
      socket.off('error', onError);
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    const onData = (chunk) => {
      buffered = Buffer.concat([buffered, chunk]);
      if (buffered.length < 4) return;
      const length = buffered.readInt32LE(0);
      if (length < 16 || length > 1024 * 1024) {
        cleanup();
        reject(new Error('Invalid response frame size'));
        return;
      }
      if (buffered.length >= length) {
        cleanup();
        resolve(buffered.subarray(0, length));
      }
    };
    socket.on('data', onData);
    socket.on('error', onError);
  });
}

async function sendCommand(socket, command, requestId) {
  const response = readFrame(socket);
  socket.write(commandFrame(command, requestId));
  return response;
}

test('serves a modern hello and denies authentication without forwarding payloads', async (t) => {
  const events = [];
  const server = createDecoyServer({
    host: '127.0.0.1',
    port: 0,
    maxConnections: 4,
    maxMessageBytes: 1024 * 1024,
    idleTimeoutMs: 5000,
  }, (event) => events.push(event));

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const socket = net.connect(server.address().port, '127.0.0.1');
  await once(socket, 'connect');
  t.after(async () => {
    socket.destroy();
    server.close();
    if (server.listening) await once(server, 'close');
  });

  const hello = await sendCommand(socket, 'hello', 101);
  assert.equal(hello.readInt32LE(8), 101);
  assert.equal(hello.readInt32LE(12), 2013);
  assert.ok(hello.includes(Buffer.from('helloOk')));

  const auth = await sendCommand(socket, 'saslStart', 102);
  assert.equal(auth.readInt32LE(8), 102);
  assert.ok(auth.includes(Buffer.from('Unauthorized')));
  assert.ok(auth.includes(Buffer.from('Authentication and database commands are disabled')));

  assert.ok(events.some((event) => event.event === 'protocol.command' && event.command === 'hello'));
  assert.ok(events.some((event) => event.event === 'protocol.command' && event.command === 'saslstart'));
  assert.ok(!events.some((event) => Object.hasOwn(event, 'payload')));
});

test('requires explicit opt-in for non-loopback binding', () => {
  const { parseConfig } = require('../index');
  assert.throws(() => parseConfig({ HOST: '0.0.0.0' }, []), /Non-loopback binding is disabled/);
  const allowed = parseConfig({ HOST: '0.0.0.0', ALLOW_PUBLIC_LISTEN: 'true' }, []);
  assert.equal(allowed.host, '0.0.0.0');
  assert.equal(allowed.allowPublicListen, true);
});
