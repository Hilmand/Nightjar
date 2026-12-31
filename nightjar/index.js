'use strict';

const fs = require('node:fs');
const net = require('node:net');
const { randomUUID } = require('node:crypto');
const {
  buildCommandReply,
  encodeOpMsgResponse,
  parseWireMessage,
} = require('./lib/protocol');

const DEFAULTS = Object.freeze({
  host: '127.0.0.1',
  port: 27017,
  maxConnections: 128,
  maxMessageBytes: 1024 * 1024,
  idleTimeoutMs: 30_000,
});
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);
const MAX_ALLOWED_MESSAGE_BYTES = 48 * 1024 * 1024;

function parseInteger(value, name, min, max) {
  if (!/^(0|[1-9]\d*)$/.test(String(value))) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }
  return parsed;
}

function parseConfig(env = process.env, argv = process.argv.slice(2)) {
  const values = {
    host: env.HOST || DEFAULTS.host,
    port: env.PORT || String(DEFAULTS.port),
    maxConnections: env.MAX_CONNECTIONS || String(DEFAULTS.maxConnections),
    maxMessageBytes: env.MAX_MESSAGE_BYTES || String(DEFAULTS.maxMessageBytes),
    idleTimeoutMs: env.IDLE_TIMEOUT_MS || String(DEFAULTS.idleTimeoutMs),
    logFile: env.LOG_FILE || '',
    allowPublicListen: env.ALLOW_PUBLIC_LISTEN === 'true',
  };
  const flags = {
    '--host': 'host',
    '--port': 'port',
    '--max-connections': 'maxConnections',
    '--max-message-bytes': 'maxMessageBytes',
    '--idle-timeout-ms': 'idleTimeoutMs',
    '--log-file': 'logFile',
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      return { help: true };
    }
    if (arg === '--allow-public-listen') {
      values.allowPublicListen = true;
      continue;
    }
    const equalsAt = arg.indexOf('=');
    const name = equalsAt === -1 ? arg : arg.slice(0, equalsAt);
    const key = flags[name];
    if (!key) {
      throw new Error(`Unknown option: ${arg}`);
    }
    const value = equalsAt === -1 ? argv[++index] : arg.slice(equalsAt + 1);
    if (value === undefined || value === '' || value.startsWith('--')) {
      throw new Error(`${name} requires a value.`);
    }
    values[key] = value;
  }

  const host = String(values.host).trim();
  if (!host) throw new Error('HOST must not be empty.');
  if (!LOOPBACK_HOSTS.has(host) && !values.allowPublicListen) {
    throw new Error('Non-loopback binding is disabled by default; explicitly set ALLOW_PUBLIC_LISTEN=true or pass --allow-public-listen only in a controlled lab.');
  }

  return {
    host,
    port: parseInteger(values.port, 'PORT', 0, 65535),
    maxConnections: parseInteger(values.maxConnections, 'MAX_CONNECTIONS', 1, 8192),
    maxMessageBytes: parseInteger(values.maxMessageBytes, 'MAX_MESSAGE_BYTES', 21, MAX_ALLOWED_MESSAGE_BYTES),
    idleTimeoutMs: parseInteger(values.idleTimeoutMs, 'IDLE_TIMEOUT_MS', 1000, 600_000),
    logFile: String(values.logFile || ''),
    allowPublicListen: Boolean(values.allowPublicListen),
  };
}

function createEventLogger(logFile = '') {
  let output = null;
  if (logFile) {
    output = fs.createWriteStream(logFile, { flags: 'a', mode: 0o600 });
    output.on('error', (error) => {
      process.stderr.write(`Nightjar log file error (${error.code || 'IO_ERROR'}).\n`);
    });
  }

  return (event) => {
    const line = `${JSON.stringify({ timestamp: new Date().toISOString(), ...event })}\n`;
    process.stdout.write(line);
    if (output) output.write(line);
  };
}

function createDecoyServer(config, logEvent = () => {}) {
  const activeSockets = new Set();
  let nextConnectionId = 1;
  const server = net.createServer((socket) => {
    if (activeSockets.size >= config.maxConnections) {
      logEvent({ event: 'connection.rejected', peer: socket.remoteAddress || null, reason: 'capacity' });
      socket.destroy();
      return;
    }

    activeSockets.add(socket);
    const sessionId = randomUUID();
    const connectionId = nextConnectionId;
    nextConnectionId = nextConnectionId >= 2_000_000_000 ? 1 : nextConnectionId + 1;
    let pending = Buffer.alloc(0);

    socket.setNoDelay(true);
    socket.setTimeout(config.idleTimeoutMs);
    logEvent({
      event: 'connection.open',
      sessionId,
      peer: socket.remoteAddress || null,
      peerPort: socket.remotePort || null,
    });

    socket.on('timeout', () => {
      logEvent({ event: 'connection.timeout', sessionId });
      socket.destroy();
    });

    socket.on('data', (chunk) => {
      try {
        pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
        while (pending.length >= 4) {
          const frameLength = pending.readInt32LE(0);
          if (frameLength < 16 || frameLength > config.maxMessageBytes) {
            throw Object.assign(new Error('invalid_frame_length'), { code: 'invalid_frame_length' });
          }
          if (pending.length < frameLength) break;

          const frame = pending.subarray(0, frameLength);
          pending = pending.subarray(frameLength);
          const message = parseWireMessage(frame, config.maxMessageBytes);
          logEvent({
            event: 'protocol.command',
            sessionId,
            command: message.command,
            opcode: message.opcode,
            frameBytes: frameLength,
          });

          // OP_MSG moreToCome requests are unacknowledged by definition.
          if ((message.flags & 0x2) !== 0) continue;

          const document = buildCommandReply(message.command, connectionId);
          const response = encodeOpMsgResponse(document, message.requestId, connectionId);
          if (!socket.write(response)) {
            socket.pause();
            socket.once('drain', () => socket.resume());
          }
        }
        if (pending.length > config.maxMessageBytes) {
          throw Object.assign(new Error('buffer_limit'), { code: 'buffer_limit' });
        }
      } catch (error) {
        const reason = error && error.code ? error.code : 'malformed_message';
        logEvent({ event: 'protocol.rejected', sessionId, reason });
        socket.destroy();
      }
    });

    socket.on('error', (error) => {
      logEvent({ event: 'connection.error', sessionId, code: error.code || 'SOCKET_ERROR' });
    });
    socket.on('close', () => {
      activeSockets.delete(socket);
      logEvent({ event: 'connection.close', sessionId });
    });
  });

  server.activeSockets = activeSockets;
  return server;
}

function printHelp() {
  process.stdout.write(`Nightjar — isolated MongoDB-protocol decoy\n\nUsage: node index.js [options]\n\nOptions:\n  --host HOST                 Bind address (default: 127.0.0.1)\n  --port PORT                 TCP port (default: 27017)\n  --max-connections N         Concurrent connection limit (default: 128)\n  --max-message-bytes N       Maximum frame size (default: 1048576)\n  --idle-timeout-ms N         Idle timeout (default: 30000)\n  --log-file PATH             Optional append-only JSONL log file\n  --allow-public-listen       Explicitly allow non-loopback binding\n  --help, -h                  Show this help\n\nThe service never connects to an upstream database.\n`);
}

function main() {
  const config = parseConfig();
  if (config.help) {
    printHelp();
    return;
  }

  const logEvent = createEventLogger(config.logFile);
  const server = createDecoyServer(config, logEvent);
  server.on('error', (error) => {
    process.stderr.write(`Nightjar listener failed (${error.code || 'LISTEN_ERROR'}).\n`);
    process.exitCode = 1;
  });
  server.listen(config.port, config.host, () => {
    logEvent({ event: 'listener.ready', host: config.host, port: server.address().port });
  });

  let stopping = false;
  const shutdown = (signal) => {
    if (stopping) return;
    stopping = true;
    logEvent({ event: 'listener.stopping', signal });
    server.close();
    for (const socket of server.activeSockets) socket.end();
    const forceClose = setTimeout(() => {
      for (const socket of server.activeSockets) socket.destroy();
    }, 5_000);
    forceClose.unref();
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`Nightjar configuration error: ${error.message}\n`);
    process.exitCode = 2;
  }
}

module.exports = { createDecoyServer, createEventLogger, parseConfig };
