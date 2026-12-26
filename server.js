const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 5e6 });

// --- PERMANENT DATA LOG (Saves Gmail, Username, PFP & Friends) ---
const DB_FILE = path.join(__dirname, 'minicord_users.json');
let accounts = {}; // Keyed by lowercase email

if (fs.existsSync(DB_FILE)) {
  try {
    accounts = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch (e) {
    accounts = {};
  }
}

function saveDB() {
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(accounts, null, 2));
  } catch (e) {}
}

app.get('/', (req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.use(express.static(path.join(__dirname, 'public')));

// Active online sockets mapped by email
const onlineSockets = {}; // email -> socket.id
const socketToEmail = {}; // socket.id -> email

function getPublicProfile(acc) {
  return {
    email: acc.email,
    username: acc.username,
    avatar: acc.avatar,
    online: Boolean(onlineSockets[acc.email])
  };
}

function getFriendsList(email) {
  const acc = accounts[email];
  if (!acc || !acc.friends) return [];
  return acc.friends
    .map(fEmail => accounts[fEmail])
    .filter(Boolean)
    .map(getPublicProfile);
}

io.on('connection', (socket) => {
  // Login or Sign Up with Gmail (also restores client backup if Render slept)
  socket.on('gmail-auth', ({ email, username, avatar, backupFriends }) => {
    if (!email) return;
    const cleanEmail = email.trim().toLowerCase();

    if (!accounts[cleanEmail]) {
      accounts[cleanEmail] = {
        email: cleanEmail,
        username: username || cleanEmail.split('@').at(0),
        avatar: avatar || '',
        friends: Array.isArray(backupFriends) ? backupFriends : []
      };
    } else {
      // Update username/avatar if provided on fresh setup, or keep saved ones
      if (username && !accounts[cleanEmail].username) accounts[cleanEmail].username = username;
      if (avatar && !accounts[cleanEmail].avatar) accounts[cleanEmail].avatar = avatar;
      // Merge any friends stored in browser backup
      if (Array.isArray(backupFriends)) {
        backupFriends.forEach(f => {
          if (f !== cleanEmail && !accounts[cleanEmail].friends.includes(f)) {
            accounts[cleanEmail].friends.push(f);
          }
        });
      }
    }

    saveDB();
    onlineSockets[cleanEmail] = socket.id;
    socketToEmail[socket.id] = cleanEmail;

    // Send account + saved friends list back to user
    socket.emit('auth-success', {
      profile: getPublicProfile(accounts[cleanEmail]),
      friends: getFriendsList(cleanEmail)
    });

    // Notify friends that this user is now online
    accounts[cleanEmail].friends.forEach(fEmail => {
      const fSock = onlineSockets[fEmail];
      if (fSock) {
        io.to(fSock).emit('friend-status', { email: cleanEmail, online: true });
      }
    });
  });

  // Update Username or Avatar permanently
  socket.on('update-profile', ({ username, avatar }) => {
    const email = socketToEmail[socket.id];
    if (!email || !accounts[email]) return;
    if (username) accounts[email].username = username.trim();
    if (avatar) accounts[email].avatar = avatar;
    saveDB();

    const pub = getPublicProfile(accounts[email]);
    socket.emit('profile-updated', pub);

    // Update friends live
    accounts[email].friends.forEach(fEmail => {
      const fSock = onlineSockets[fEmail];
      if (fSock) io.to(fSock).emit('friend-updated', pub);
    });
  });

  // Easy Friending: Search & Add by Gmail OR Username!
  socket.on('add-friend', (query) => {
    const myEmail = socketToEmail[socket.id];
    if (!myEmail || !accounts[myEmail] || !query) return;

    const cleanQ = query.trim().toLowerCase();
    const target = Object.values(accounts).find(
      u => u.email === cleanQ || u.username.toLowerCase() === cleanQ
    );

    if (!target) {
      socket.emit('friend-error', 'No user found with that Gmail or Username! Make sure they signed into MiniCord once.');
      return;
    }
    if (target.email === myEmail) {
      socket.emit('friend-error', 'You cannot add yourself!');
      return;
    }

    // Save both ways in permanent data log
    if (!accounts[myEmail].friends.includes(target.email)) {
      accounts[myEmail].friends.push(target.email);
    }
    if (!target.friends.includes(myEmail)) {
      target.friends.push(myEmail);
    }
    saveDB();

    socket.emit('friend-added', getPublicProfile(target));
    const targetSock = onlineSockets[target.email];
    if (targetSock) {
      io.to(targetSock).emit('friend-added', getPublicProfile(accounts[myEmail]));
    }
  });

  // Private Text & Photo Messages (Routed by Gmail so it never breaks on refresh)
  socket.on('private-message', ({ toEmail, text, image }) => {
    const myEmail = socketToEmail[socket.id];
    const sender = accounts[myEmail];
    if (!sender || !toEmail) return;

    const targetSock = onlineSockets[toEmail];
    if (targetSock) {
      io.to(targetSock).emit('private-message', {
        fromEmail: sender.email,
        fromName: sender.username,
        fromAvatar: sender.avatar,
        text,
        image
      });
    }
  });

  // WebRTC Voice, Camera & 1080p 60fps Screen Signaling (Routed by Gmail)
  socket.on('call-offer', ({ toEmail, offer }) => {
    const myEmail = socketToEmail[socket.id];
    const sender = accounts[myEmail];
    const targetSock = onlineSockets[toEmail];
    if (sender && targetSock) {
      io.to(targetSock).emit('call-offer', {
        fromEmail: sender.email,
        fromName: sender.username,
        fromAvatar: sender.avatar,
        offer
      });
    }
  });

  socket.on('call-answer', ({ toEmail, answer }) => {
    const myEmail = socketToEmail[socket.id];
    const targetSock = onlineSockets[toEmail];
    if (myEmail && targetSock) {
      io.to(targetSock).emit('call-answer', { fromEmail: myEmail, answer });
    }
  });

  socket.on('ice-candidate', ({ toEmail, candidate }) => {
    const myEmail = socketToEmail[socket.id];
    const targetSock = onlineSockets[toEmail];
    if (myEmail && targetSock) {
      io.to(targetSock).emit('ice-candidate', { fromEmail: myEmail, candidate });
    }
  });

  socket.on('media-state', ({ toEmail, kind, active }) => {
    const targetSock = onlineSockets[toEmail];
    if (targetSock) {
      io.to(targetSock).emit('media-state', { kind, active });
    }
  });

  socket.on('end-call', ({ toEmail }) => {
    const targetSock = onlineSockets[toEmail];
    if (targetSock) {
      io.to(targetSock).emit('end-call');
    }
  });

  socket.on('disconnect', () => {
    const email = socketToEmail[socket.id];
    if (email) {
      delete onlineSockets[email];
      delete socketToEmail[socket.id];
      if (accounts[email]) {
        accounts[email].friends.forEach(fEmail => {
          const fSock = onlineSockets[fEmail];
          if (fSock) io.to(fSock).emit('friend-status', { email, online: false });
        });
      }
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`MiniCord Account Server running on port ${PORT}`);
});