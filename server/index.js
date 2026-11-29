import http from 'node:http';
import fs from 'node:fs';
import { WebSocketServer } from 'ws';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import qrcode from 'qrcode-terminal';
import { FilePersistence } from './persistence.js';
import { setupWSConnection, setPersistence, docs, roomPasswords, createdRooms, roomBans, isUserBanned, disconnectRoomUser } from './utils.js';
import { createRuntimesManager } from './runtimes.js';
import { createExtensionsProxy } from './extensions.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.data': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8'
};

function serveFile(res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';

  if (filePath.includes(path.sep + 'assets' + path.sep)) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  } else {
    res.setHeader('Cache-Control', 'no-cache');
  }

  res.writeHead(200, { 'Content-Type': contentType });
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('Internal Server Error');
    }
  });
  stream.pipe(res);
}

export function createSyncServer({
  port = parseInt(process.env.PORT || '1234', 10),
  host = process.env.HOST || '0.0.0.0',
  dataDir = process.env.DATA_DIR || path.join(__dirname, 'data'),
  clientDir = process.env.CLIENT_DIR || path.resolve(__dirname, '../client/dist'),
  verbose = true,
  runtimesManager = null,
  extensionsProxy = null
} = {}) {
  const persistence = new FilePersistence(dataDir);
  setPersistence(persistence);
  const ownedRuntimes = !runtimesManager;
  const runtimes = runtimesManager || createRuntimesManager({
    autoStartJob: true
  });
  const extensions = extensionsProxy || createExtensionsProxy();

  function readJsonBody(req) {
    return new Promise((resolve) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
        if (body.length > 1e6) {
          req.destroy();
          resolve(null);
        }
      });
      req.on('end', () => {
        try {
          resolve(body ? JSON.parse(body) : {});
        } catch (_) {
          resolve(null);
        }
      });
      req.on('error', () => resolve(null));
    });
  }
  const server = http.createServer(async (req, res) => {
    // Global CORS headers for cross-origin access
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS, HEAD');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;

    // Runtime versions & remote execution API
    if (pathname === '/api/runtimes' && req.method === 'GET') {
      try {
        const refresh = parsedUrl.searchParams.get('refresh') === '1';
        const payload = await runtimes.getRuntimesPayload({ refresh });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(payload, null, 2));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err?.message || 'Failed to read runtimes' }));
      }
      return;
    }

    if (pathname === '/api/run' && req.method === 'POST') {
      await runtimes.proxyRunRequest(req, res);
      return;
    }

    if (pathname.startsWith('/api/extensions/')) {
      const handled = await extensions.handleRequest(req, res, parsedUrl);
      if (handled) return;
    }

    // Health endpoint
    if (pathname === '/health') {
      let totalClients = 0;
      for (const doc of docs.values()) {
        totalClients += doc.conns ? doc.conns.size : 0;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        status: 'ok',
        service: 'offcode-sync-server',
        uptime: process.uptime(),
        rooms: docs.size,
        roomsCount: docs.size,
        clientsCount: totalClients,
        memory: process.memoryUsage()
      }));
      return;
    }

    // Room existence check endpoint: /api/room-check/:roomId
    if (pathname.startsWith('/api/room-check/')) {
      const rawRoom = pathname.slice('/api/room-check/'.length);
      const roomName = decodeURIComponent(rawRoom).trim().toLowerCase();
      if (!roomName) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Room name required', exists: false }));
        return;
      }

      const inMemoryDoc = docs.get(roomName);
      const hasActiveConnections = inMemoryDoc && inMemoryDoc.conns ? inMemoryDoc.conns.size > 0 : false;
      const activeUsers = inMemoryDoc && inMemoryDoc.awareness ? inMemoryDoc.awareness.getStates().size : 0;

      let hasDiskData = false;
      try {
        if (persistence && typeof persistence.hasDoc === 'function') {
          hasDiskData = persistence.hasDoc(roomName);
        } else if (persistence && typeof persistence.getFilePath === 'function') {
          const filePath = persistence.getFilePath(roomName);
          hasDiskData = fs.existsSync(filePath) && fs.statSync(filePath).size > 0;
        }
      } catch (_) {}

      // If room has 0 active connections and wasn't created by a host in this session,
      // purge any leftover disk data so empty abandoned rooms are NOT kept!
      if (!hasActiveConnections && !createdRooms.has(roomName) && process.env.NODE_ENV !== 'test') {
        if (persistence && typeof persistence.deleteDoc === 'function') {
          persistence.deleteDoc(roomName);
        }
        hasDiskData = false;
      }

      const exists = Boolean(
        hasActiveConnections ||
        createdRooms.has(roomName) ||
        (process.env.NODE_ENV === 'test' && hasDiskData)
      );
      const hasPassword = roomPasswords.has(roomName);
      const queryUid = (parsedUrl.searchParams.get('uid') || '').trim();
      const banned = Boolean(queryUid && isUserBanned(roomName, queryUid));

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        room: roomName,
        exists,
        hasPassword,
        banned,
        activeUsers,
        hasActiveConnections,
        hasDiskData
      }));
      return;
    }

    // Explicit room creation with optional password: POST /api/rooms/create
    if (req.method === 'POST' && pathname === '/api/rooms/create') {
      const data = await readJsonBody(req);
      if (!data || !data.room || typeof data.room !== 'string') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Room name required' }));
        return;
      }
      const roomName = data.room.trim().toLowerCase();
      createdRooms.add(roomName);
      if (data.password && typeof data.password === 'string' && data.password.trim()) {
        roomPasswords.set(roomName, data.password.trim());
      } else {
        roomPasswords.delete(roomName);
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        room: roomName,
        hasPassword: roomPasswords.has(roomName)
      }));
      return;
    }

    // Verify room password: POST /api/rooms/verify-password
    if (req.method === 'POST' && pathname === '/api/rooms/verify-password') {
      const data = await readJsonBody(req);
      if (!data || !data.room || typeof data.room !== 'string') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Room name required', valid: false }));
        return;
      }
      const roomName = data.room.trim().toLowerCase();
      if (!roomPasswords.has(roomName)) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ valid: true }));
        return;
      }

      const expected = roomPasswords.get(roomName);
      const provided = (data.password || '').trim();
      if (expected === provided) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ valid: true }));
      } else {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ valid: false, error: 'Incorrect room password' }));
      }
      return;
    }

    // Shutdown room completely and delete files: DELETE /api/rooms/:roomId or POST /api/rooms/shutdown/:roomId
    if (
      (req.method === 'DELETE' && pathname.startsWith('/api/rooms/')) ||
      (req.method === 'POST' && pathname.startsWith('/api/rooms/shutdown/'))
    ) {
      const prefix = pathname.startsWith('/api/rooms/shutdown/') ? '/api/rooms/shutdown/' : '/api/rooms/';
      const rawRoom = pathname.slice(prefix.length);
      const roomName = decodeURIComponent(rawRoom).trim().toLowerCase();
      if (!roomName) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Room name required' }));
        return;
      }

      const inMemoryDoc = docs.get(roomName);
      if (inMemoryDoc) {
        try {
          inMemoryDoc.getMap('files').clear();
          inMemoryDoc.getMap('drafts').clear();
          inMemoryDoc.getMap('draftBases').clear();
          inMemoryDoc.getMap('proposals').clear();
          inMemoryDoc.getMap('meta').clear();
          const chatArr = inMemoryDoc.getArray('chat');
          if (chatArr && chatArr.length > 0) {
            chatArr.delete(0, chatArr.length);
          }
          inMemoryDoc.destroy();
        } catch (_) {}
        docs.delete(roomName);
      }
      if (persistence && typeof persistence.deleteDoc === 'function') {
        persistence.deleteDoc(roomName);
      }
      createdRooms.delete(roomName);
      roomPasswords.delete(roomName);
      roomBans.delete(roomName);

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        message: `Room "${roomName}" shut down and all room files deleted.`
      }));
      return;
    }

    // Host moderation endpoint (Kick / Ban / Unban): POST /api/rooms/moderate
    if (req.method === 'POST' && pathname === '/api/rooms/moderate') {
      const data = await readJsonBody(req);
      const roomName = (data?.room || '').trim().toLowerCase();
      const requesterId = (data?.requesterId || '').trim();
      const targetUserId = (data?.targetUserId || '').trim();
      const targetName = (data?.targetName || 'User').trim();
      const action = (data?.action || '').trim().toLowerCase();

      if (!roomName || !requesterId || !targetUserId || !['kick', 'ban', 'unban'].includes(action)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid moderation request.' }));
        return;
      }

      const inMemoryDoc = docs.get(roomName);
      if (!inMemoryDoc) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Room not found.' }));
        return;
      }

      const hostId = inMemoryDoc.getMap('meta')?.get('hostId');
      if (hostId && hostId !== requesterId) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Only the room host can perform moderation actions.' }));
        return;
      }

      if (targetUserId === requesterId) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Host cannot kick or ban themselves.' }));
        return;
      }

      if (action === 'kick') {
        const disconnected = disconnectRoomUser(roomName, targetUserId, 4403, 'Kicked by host');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, action: 'kick', disconnected }));
        return;
      }

      if (action === 'ban') {
        if (!roomBans.has(roomName)) {
          roomBans.set(roomName, new Map());
        }
        const banEntry = { userId: targetUserId, name: targetName, bannedAt: Date.now() };
        roomBans.get(roomName).set(targetUserId, banEntry);
        try {
          inMemoryDoc.getMap('banned').set(targetUserId, banEntry);
        } catch (_) {}
        const disconnected = disconnectRoomUser(roomName, targetUserId, 4409, 'Banned by host');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, action: 'ban', disconnected }));
        return;
      }

      if (action === 'unban') {
        roomBans.get(roomName)?.delete(targetUserId);
        try {
          inMemoryDoc.getMap('banned').delete(targetUserId);
        } catch (_) {}
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, action: 'unban' }));
        return;
      }
    }

    // Active rooms status endpoint
    if (pathname === '/rooms') {
      if (process.env.NODE_ENV === 'production') {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not Found');
        return;
      }

      const roomList = [];
      for (const [name, doc] of docs.entries()) {
        roomList.push({
          room: name,
          connections: doc.conns ? doc.conns.size : 0,
          awarenessUsers: doc.awareness ? doc.awareness.getStates().size : 0
        });
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ rooms: roomList }, null, 2));
      return;
    }

    // Static Client Assets & SPA Fallback
    if (req.method === 'GET' || req.method === 'HEAD') {
      const decodedPath = decodeURIComponent(pathname);
      const filePath = path.resolve(clientDir, '.' + decodedPath);

      // Prevent directory traversal attacks
      if (filePath.startsWith(clientDir) && fs.existsSync(filePath)) {
        const stat = fs.statSync(filePath);
        if (stat.isFile()) {
          serveFile(res, filePath);
          return;
        }
      }

      // SPA fallback: any route without matching file serves index.html
      const indexPath = path.join(clientDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        serveFile(res, indexPath);
        return;
      }

      // Friendly fallback if client is not built yet
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!DOCTYPE html>
<html>
<head><title>OffCode Sync Server</title></head>
<body style="font-family:sans-serif;padding:2rem;">
  <h2>OffCode Sync Server Running</h2>
  <p>To view the web editor, run <code>npm run build</code> in the root folder to build the client.</p>
  <p>WebSocket sync endpoint: <code>ws://&lt;host&gt;:${port}/&lt;roomId&gt;</code></p>
  <p>Health check: <a href="/health">/health</a></p>
</body>
</html>`);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found');
  });

  // WebSocket Server for Yjs Sync with 10MB payload limit
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 10 * 1024 * 1024
  });

  wss.on('connection', (ws, req) => {
    ws.on('error', (err) => {
      if (verbose) {
        console.warn('[Yjs Server] Client socket warning:', err.message);
      }
    });

    const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const rawRoom = parsedUrl.pathname.slice(1);
    // Room codes are case-insensitive and trimmed
    const roomName = decodeURIComponent(rawRoom || 'default').trim().toLowerCase();

    setupWSConnection(ws, req, { docName: roomName });
  });

  server.on('upgrade', (request, socket, head) => {
    socket.on('error', () => {
      try {
        socket.destroy();
      } catch (_) {}
    });

    const parsedUrl = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;

    // Don't upgrade plain HTTP endpoints
    if (pathname === '/health' || pathname === '/rooms' || pathname.startsWith('/rooms/') || pathname.startsWith('/api/')) {
      socket.destroy();
      return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  let running = false;

  const start = () => new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      running = true;
      if (verbose) {
        const networkInterfaces = os.networkInterfaces();
        const lanIps = [];
        for (const name of Object.keys(networkInterfaces)) {
          for (const iface of networkInterfaces[name]) {
            if (iface.family === 'IPv4' && !iface.internal) {
              lanIps.push(iface.address);
            }
          }
        }

        console.log(`====================================================`);
        console.log(`🚀 OffCode All-in-One Server running on port ${port}`);
        console.log(`💻 Local URL:        http://localhost:${port}`);
        console.log(`📡 WebSocket URL:    ws://localhost:${port}/<roomId>`);
        console.log(`🩺 Health check:     http://localhost:${port}/health`);

        if (lanIps.length > 0) {
          console.log(`\n🌐 Share these link(s) with your friend on the same Wi-Fi:`);
          lanIps.forEach((ip) => {
            console.log(`   👉 http://${ip}:${port}`);
          });

          const primaryUrl = `http://${lanIps[0]}:${port}`;
          console.log(`\n📱 Scan this QR code on a phone or second device:`);
          try {
            qrcode.generate(primaryUrl, { small: true });
          } catch (_) {}
        }
        console.log(`💾 Persistence dir: ${dataDir}`);
        console.log(`📦 Serving SPA from: ${clientDir}`);
        console.log(`====================================================\n`);
      }
      resolve({ port, host, server, wss, persistence, docs });
    });
  });

  const stop = () => new Promise((resolve) => {
    if (ownedRuntimes) {
      runtimes.stopBackgroundJob();
    }
    if (!running) {
      resolve();
      return;
    }
    try {
      persistence.flushAll(docs);
    } catch (e) {
      console.error('Error flushing persistence:', e);
    }

    for (const client of wss.clients) {
      try {
        client.terminate();
      } catch (_) {}
    }

    wss.close(() => {
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      server.close(() => {
        running = false;
        resolve();
      });
    });
  });

  return { server, wss, persistence, docs, runtimes, start, stop, port, host };
}

// Auto-start when executed directly from CLI: `node server/index.js`
const isMain = process.argv[1] && (
  path.resolve(process.argv[1]) === path.resolve(__filename) ||
  process.argv[1].endsWith('server/index.js') ||
  process.argv[1].endsWith('server\\index.js')
);

if (isMain) {
  const instance = createSyncServer({ verbose: true });
  instance.start().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });

  let isShuttingDown = false;
  const handleShutdown = (signal) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`\n[Server] Received ${signal}. Shutting down cleanly...`);
    instance.stop().then(() => {
      process.exit(0);
    });
  };

  process.on('SIGINT', () => handleShutdown('SIGINT'));
  process.on('SIGTERM', () => handleShutdown('SIGTERM'));
}
