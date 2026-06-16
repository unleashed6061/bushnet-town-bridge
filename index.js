const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const cors = require('cors');

const app = express();
app.use(cors());
app.use(express.json());

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*", methods: ["GET", "POST"] }
});

// ── Town user registry: name -> socket ──────────────────────
// Lets us route private (DM) messages to a specific town browser.
const townUsers = new Map(); // name -> socket.id
const socketNames = new Map(); // socket.id -> name

// Queue of messages waiting to be picked up by the ESP32 (field side).
// The ESP32 polls /api/poll every few seconds and we hand it everything queued.
let fieldQueue = [];

// Names currently known to be active in the field (kept fresh by ESP32 pushes)
const fieldUsers = new Set();

// Serve the town chat page at the root URL
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'town.html'));
});
app.use(express.static(__dirname));

function broadcastTownUserList() {
  const list = [
    ...Array.from(townUsers.keys()).map(n => ({ n, loc: 'town' })),
    ...Array.from(fieldUsers).map(n => ({ n, loc: 'field' }))
  ];
  io.emit('userlist', { users: list, count: list.length });
}

// ====================== TOWN CLIENTS (Web Browser) ======================
io.on('connection', (socket) => {
  console.log(`Town socket connected: ${socket.id}`);

  socket.emit('system', { text: 'Connected to BushNet Town Bridge' });

  // Town user registers a name when they join
  socket.on('register', (data) => {
    const name = (data && data.name || '').trim();
    if (!name) return;

    townUsers.set(name, socket.id);
    socketNames.set(socket.id, name);

    io.emit('fieldMessage', {
      type: 'system',
      text: name + ' joined from town',
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    });

    broadcastTownUserList();
  });

  // Public message from town -> broadcast to all + queue for field
  socket.on('townMessage', (data) => {
    const name = socketNames.get(socket.id) || data.from || 'Town Command';
    const out = {
      type: 'town',
      name: name,
      text: data.text,
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    };

    io.emit('fieldMessage', out);   // show on other town screens
    fieldQueue.push(out);           // ESP32 picks this up on next poll
  });

  // Private message from town -> either to another town user (direct socket)
  // or to a field user (queued for ESP32, tagged with "to")
  socket.on('privateMessage', (data) => {
    const name = socketNames.get(socket.id) || data.from || 'Town Command';
    const to = (data.to || '').trim();
    if (!to || !data.text) return;

    const out = {
      type: 'private',
      name: name,
      to: to,
      text: data.text,
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    };

    if (townUsers.has(to)) {
      // Deliver directly to that town browser's socket
      const targetSocketId = townUsers.get(to);
      io.to(targetSocketId).emit('privateMessage', out);
      // Echo back to sender too, so their own UI shows it sent
      socket.emit('privateMessage', out);
    } else {
      // Assume it's a field user — queue it, ESP32 will route it locally
      fieldQueue.push(out);
      socket.emit('privateMessage', out); // echo to sender
    }
  });

  socket.on('disconnect', () => {
    const name = socketNames.get(socket.id);
    if (name) {
      townUsers.delete(name);
      socketNames.delete(socket.id);
      io.emit('fieldMessage', {
        type: 'system',
        text: name + ' disconnected from town',
        time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      });
      broadcastTownUserList();
    }
    console.log(`Town socket disconnected: ${socket.id}`);
  });
});

// ====================== FIELD -> TOWN (from ESP32, push) ======================
// Public field messages, joins/leaves, SOS, announcements, AND
// private messages addressed to a town user (msg.type === 'private', msg.to set)
app.post('/api/bridge', (req, res) => {
  const msg = req.body;
  console.log('From BushNet Field:', msg);

  // Track field users for the merged user list
  if (msg.type === 'join' && msg.name) fieldUsers.add(msg.name);
  if (msg.type === 'leave' && msg.name) fieldUsers.delete(msg.name);

  if (msg.type === 'private' && msg.to) {
    // Route directly to the named town user if they're connected
    if (townUsers.has(msg.to)) {
      io.to(townUsers.get(msg.to)).emit('privateMessage', msg);
    }
  } else {
    // Public-style message -> everyone in town sees it
    io.emit('fieldMessage', msg);
  }

  if (msg.type === 'join' || msg.type === 'leave') broadcastTownUserList();

  res.status(200).json({ status: "relayed" });
});

// Field can also ask for the current full user list (field + town)
app.get('/api/userlist', (req, res) => {
  const list = [
    ...Array.from(townUsers.keys()).map(n => ({ n, loc: 'town' })),
    ...Array.from(fieldUsers).map(n => ({ n, loc: 'field' }))
  ];
  res.json({ users: list, count: list.length });
});

// ====================== TOWN -> FIELD (ESP32 polls this) ======================
// ESP32 calls this every few seconds. We return everything queued since
// the last poll (public town messages AND private messages addressed to
// field users), then clear the queue.
app.get('/api/poll', (req, res) => {
  const pending = fieldQueue;
  fieldQueue = [];
  res.status(200).json({ messages: pending });
});

// Simple health check
app.get('/health', (req, res) => {
  res.json({
    status: "ok",
    townUsers: Array.from(townUsers.keys()),
    fieldUsers: Array.from(fieldUsers),
    queued: fieldQueue.length,
    uptime: process.uptime()
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`BushNet Town Bridge running on port ${PORT}`);
  console.log(`Field push endpoint:   POST /api/bridge`);
  console.log(`Field poll endpoint:   GET  /api/poll`);
  console.log(`Field userlist:        GET  /api/userlist`);
});
