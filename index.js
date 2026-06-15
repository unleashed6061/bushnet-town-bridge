const express = require('express');
const http = require('http');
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

// ====================== TOWN CLIENTS (Web Browser) ======================
io.on('connection', (socket) => {
  townClients++;
  console.log(`🌍 Town client connected | Total: ${townClients}`);

  // Send welcome message
  socket.emit('system', { text: '✅ Connected to BushNet Town Bridge' });

  // Receive message from Town → Forward to Field via HTTP (if needed)
  socket.on('townMessage', (data) => {
    console.log('📤 From Town:', data);
    
    // Broadcast to all other town clients
    io.emit('fieldMessage', {
      type: 'town',
      name: data.from || 'Town Command',
      text: data.text,
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    });
  });

  socket.on('disconnect', () => {
    townClients--;
    console.log(`🌍 Town client disconnected | Total: ${townClients}`);
  });
});

// ====================== FIELD → TOWN (from ESP32) ======================
app.post('/api/bridge', (req, res) => {
  const msg = req.body;
  console.log('📥 From BushNet Field:', msg);

  // Forward to all town web clients
  io.emit('fieldMessage', msg);

  res.status(200).json({ status: "relayed" });
});

// Simple health check
app.get('/health', (req, res) => {
  res.json({ 
    status: "ok", 
    townClients: townClients,
    uptime: process.uptime()
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`🚀 BushNet Town Bridge running on port ${PORT}`);
  console.log(`📡 Field endpoint: /api/bridge`);
});