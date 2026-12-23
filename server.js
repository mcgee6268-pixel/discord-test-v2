const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// Force the browser to load index.html as a real webpage (never a download)
app.get('/', (req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.use(express.static(path.join(__dirname, 'public')));

const users = {};

io.on('connection', (socket) => {
  socket.on('register', (username) => {
    const friendCode = `${username}-${Math.floor(1000 + Math.random() * 9000)}`;
    users[socket.id] = { id: socket.id, username, friendCode };
    socket.emit('registered', users[socket.id]);
  });

  socket.on('add-friend-by-code', (code) => {
    const targetUser = Object.values(users).find(u => u.friendCode === code);
    const sender = users[socket.id];
    if (targetUser && sender && targetUser.id !== sender.id) {
      socket.emit('friend-added', targetUser);
      io.to(targetUser.id).emit('friend-added', sender);
    }
  });

  socket.on('private-message', ({ toId, text }) => {
    const sender = users[socket.id];
    if (sender) {
      io.to(toId).emit('private-message', {
        fromId: sender.id,
        fromName: sender.username,
        text
      });
    }
  });

  socket.on('call-offer', ({ toId, offer }) => {
    const sender = users[socket.id];
    if (sender) {
      io.to(toId).emit('call-offer', { fromId: sender.id, fromName: sender.username, offer });
    }
  });

  socket.on('call-answer', ({ toId, answer }) => {
    io.to(toId).emit('call-answer', { fromId: socket.id, answer });
  });

  socket.on('ice-candidate', ({ toId, candidate }) => {
    io.to(toId).emit('ice-candidate', { fromId: socket.id, candidate });
  });

  socket.on('end-call', ({ toId }) => {
    io.to(toId).emit('end-call');
  });

  socket.on('disconnect', () => {
    delete users[socket.id];
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Chat & Voice server running on port ${PORT}`);
});
