import http from 'node:http';
import { Server as SocketIOServer } from 'socket.io';
import { createApp, isAllowedCorsOrigin } from './app.js';
import { env } from './config/env.js';
import { purgeExpiredPrintFiles12h } from './services/storageCleanup.js';

const app = createApp();
const server = http.createServer(app);

export const io = new SocketIOServer(server, {
  cors: {
    origin: (origin, callback) => {
      if (isAllowedCorsOrigin(origin)) {
        callback(null, true);
      } else {
        callback(new Error(`Socket origin ${origin} not allowed`));
      }
    },
    credentials: true
  }
});

io.on('connection', (socket) => {
  socket.on('disconnect', () => {
    // Print agent / dashboard socket cleanup slot
  });
});

server.listen(env.PORT, '0.0.0.0', () => {
  console.log(`SoftScani backend listening on http://0.0.0.0:${env.PORT} (LAN & localhost ready)`);
  setTimeout(() => void purgeExpiredPrintFiles12h(), 5_000);
  setInterval(() => void purgeExpiredPrintFiles12h(), 30 * 60 * 1000);
});
