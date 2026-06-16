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

// Store active town clients
let townClients = 0;

// Queue of messages waiting to be picked up by the ESP32 (field side)
// The ESP32 polls /api/poll every few seconds and we hand it everything queued.
let fieldQueue = [];

// Serve the town chat page at the root URL
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'town.html'));
});
app.use(express.static(__dirname));

// ====================== TOWN CLIENTS (Web Browser) ======================
io.on('connection', (socket) => {
  townClients++;
  console.log(`Town client connected | Total: ${townClients}`);

  socket.emit('system', { text: 'Connected to BushNet Town Bridge' });

  // Receive message from Town -> push to field queue + broadcast to other town clients
  socket.on('townMessage', (data) => {
    console.log('From Town:', data);

    const out = {
      type: 'town',
      name: data.from || 'Town Command',
      text: data.text,
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    };

    // Show on other town screens
    io.emit('fieldMessage', out);

    // Queue for ESP32 to pick up on its next poll
    fieldQueue.push(out);
  });

  socket.on('disconnect', () => {
    townClients--;
    console.log(`Town client disconnected | Total: ${townClients}`);
  });
});

// ====================== FIELD -> TOWN (from ESP32, push) ======================
app.post('/api/bridge', (req, res) => {
  const msg = req.body;
  console.log('From BushNet Field:', msg);

  // Forward to all town web clients
  io.emit('fieldMessage', msg);

  res.status(200).json({ status: "relayed" });
});

// ====================== TOWN -> FIELD (ESP32 polls this) ======================
// ESP32 calls this every few seconds. We return everything queued since
// the last poll, then clear the queue.
app.get('/api/poll', (req, res) => {
  const pending = fieldQueue;
  fieldQueue = [];
  res.status(200).json({ messages: pending });
});

// Simple health check
app.get('/health', (req, res) => {
  res.json({
    status: "ok",
    townClients: townClients,
    queued: fieldQueue.length,
    uptime: process.uptime()
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`BushNet Town Bridge running on port ${PORT}`);
  console.log(`Field push endpoint:  POST /api/bridge`);
  console.log(`Field poll endpoint:  GET  /api/poll`);
});
