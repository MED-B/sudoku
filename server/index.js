require("dotenv").config({ path: __dirname + "/../.env" });

const express = require("express");
const http    = require("http");
const path    = require("path");
const { Server } = require("socket.io");
const cors    = require("cors");

const app    = express();
const server = http.createServer(app);
const io     = new Server(server, { cors: { origin: "*" } });

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "dist")));

// ── Discord OAuth token exchange ──────────────────────────────
app.post("/api/token", async (req, res) => {
  const { code } = req.body;
  const response = await fetch("https://discord.com/api/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id:     process.env.DISCORD_CLIENT_ID,
      client_secret: process.env.DISCORD_CLIENT_SECRET,
      grant_type:    "authorization_code",
      code,
    }),
  });
  const data = await response.json();
  res.json({ access_token: data.access_token });
});

// ── Serve client env vars ─────────────────────────────────────
app.get("/api/config", (req, res) => {
  const clientId = process.env.DISCORD_CLIENT_ID;
  if (!clientId) {
    return res.status(500).json({ error: "DISCORD_CLIENT_ID not set on server" });
  }
  res.json({ clientId });
});

// Debug endpoint (safe): reports whether env vars are present and returns a masked clientId
function maskId(s) {
  if (!s) return null;
  if (s.length <= 8) return s.replace(/.(?=.{4})/g, "*");
  return s.slice(0, 4) + "*".repeat(Math.max(0, s.length - 8)) + s.slice(-4);
}

app.get("/api/debug-env", (req, res) => {
  const id = process.env.DISCORD_CLIENT_ID || null;
  res.json({ clientIdSet: !!id, clientIdMasked: id ? maskId(id) : null });
});

// Helper: random puzzle generator derived from base solution
const baseSolution = [
  [5,3,4,6,7,8,9,1,2],
  [6,7,2,1,9,5,3,4,8],
  [1,9,8,3,4,2,5,6,7],
  [8,5,9,7,6,1,4,2,3],
  [4,2,6,8,5,3,7,9,1],
  [7,1,3,9,2,4,8,5,6],
  [9,6,1,5,3,7,2,8,4],
  [2,8,7,4,1,9,6,3,5],
  [3,4,5,2,8,6,1,7,9],
];

function randInt(max) { return Math.floor(Math.random() * max); }

function shuffledArray(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function generateRandomPuzzle() {
  const digits = shuffledArray([1,2,3,4,5,6,7,8,9]);
  const mapping = {};
  for (let i = 0; i < 9; i++) mapping[i+1] = digits[i];
  const solved = baseSolution.map(row => row.map(v => mapping[v]));
  const puzzle = solved.map(row => row.slice());
  const cellsToRemove = 50 + randInt(6);
  let removed = 0;
  while (removed < cellsToRemove) {
    const r = randInt(9);
    const c = randInt(9);
    if (puzzle[r][c] !== 0) {
      puzzle[r][c] = 0;
      removed++;
    }
  }
  return { puzzle, solution: solved };
}

// Create a new puzzle (POST). Optional body: { roomId }
app.post("/api/new-puzzle", (req, res) => {
  const { roomId } = req.body || {};
  console.log("[sudoku] POST /api/new-puzzle received. roomId:", roomId);
  
  if (!roomId) {
    console.error("[sudoku] /api/new-puzzle: no roomId provided");
    return res.status(400).json({ error: "roomId required" });
  }
  
  if (!rooms[roomId]) {
    console.error("[sudoku] /api/new-puzzle: room not found", roomId);
    return res.status(404).json({ error: "Room not found" });
  }
  
  let newP;
  let tries = 0;
  do {
    newP = generateRandomPuzzle();
    tries++;
    if (tries > 10) break;
  } while (roomId && rooms[roomId] && JSON.stringify(rooms[roomId].puzzle) === JSON.stringify(newP.puzzle));

  rooms[roomId].puzzle = newP.puzzle;
  rooms[roomId].solution = newP.solution;
  for (const pid of Object.keys(rooms[roomId].players)) {
    rooms[roomId].players[pid].board = newP.puzzle.map(r => [...r]);
    rooms[roomId].players[pid].finished = false;
  }
  console.log("[sudoku] /api/new-puzzle: broadcasting new puzzle to room", roomId);
  io.to(roomId).emit("game_state", { puzzle: newP.puzzle, solution: newP.solution, players: sanitizePlayers(rooms[roomId].players), host: rooms[roomId].host });

  res.json({ puzzle: newP.puzzle, solution: newP.solution });
});

// ── Game state ────────────────────────────────────────────────
const rooms = {};

function getHost(players) {
  const playerIds = Object.keys(players);
  return playerIds.length > 0 ? playerIds[0] : null;
}

function generatePuzzle() {
  return [
    [5,3,0,0,7,0,0,0,0],
    [6,0,0,1,9,5,0,0,0],
    [0,9,8,0,0,0,0,6,0],
    [8,0,0,0,6,0,0,0,3],
    [4,0,0,8,0,3,0,0,1],
    [7,0,0,0,2,0,0,0,6],
    [0,6,0,0,0,0,2,8,0],
    [0,0,0,4,1,9,0,0,5],
    [0,0,0,0,8,0,0,7,9],
  ];
}

function isSolved(board) {
  const solution = [
    [5,3,4,6,7,8,9,1,2],
    [6,7,2,1,9,5,3,4,8],
    [1,9,8,3,4,2,5,6,7],
    [8,5,9,7,6,1,4,2,3],
    [4,2,6,8,5,3,7,9,1],
    [7,1,3,9,2,4,8,5,6],
    [9,6,1,5,3,7,2,8,4],
    [2,8,7,4,1,9,6,3,5],
    [3,4,5,2,8,6,1,7,9],
  ];
  return board.every((row, r) => row.every((val, c) => val === solution[r][c]));
}

function sanitizePlayers(players) {
  return Object.fromEntries(
    Object.entries(players).map(([id, p]) => [
      id, { userId: p.userId, username: p.username, board: p.board, finished: p.finished, socketId: id }
    ])
  );
}

function getRoomsList() {
  return Object.entries(rooms).map(([roomId, room]) => ({
    roomId,
    players: Object.keys(room.players).length,
    host: room.host ? room.players[room.host]?.username : null,
  }));
}

function broadcastRoomsList() {
  io.emit("rooms_list", getRoomsList());
}

function removePlayerFromRoom(socket) {
  const previousRoomId = socket.data.roomId;
  if (!previousRoomId || !rooms[previousRoomId]) return;

  const previousRoom = rooms[previousRoomId];
  delete previousRoom.players[socket.id];
  socket.leave(previousRoomId);
  socket.data.roomId = null;

  if (Object.keys(previousRoom.players).length === 0) {
    delete rooms[previousRoomId];
    broadcastRoomsList();
    return;
  }

  if (previousRoom.host === socket.id) {
    const remainingPlayers = Object.keys(previousRoom.players);
    previousRoom.host = remainingPlayers.length > 0 ? remainingPlayers[0] : null;
  }

  io.to(previousRoomId).emit("player_left", {
    players: sanitizePlayers(previousRoom.players),
    host: previousRoom.host,
  });
  broadcastRoomsList();
}

function countFilledCells(board) {
  let count = 0;
  for (let r = 0; r < 9; r++) {
    for (let c = 0; c < 9; c++) {
      if (board[r][c] !== 0) count++;
    }
  }
  return count;
}

// ── Socket.io ─────────────────────────────────────────────────
io.on("connection", (socket) => {
  socket.emit("rooms_list", getRoomsList());

  socket.on("list_rooms", () => {
    socket.emit("rooms_list", getRoomsList());
  });

  socket.on("join_room", ({ roomId, userId, username }) => {
    if (!roomId || !userId || !username) return;

    if (socket.data.roomId && socket.data.roomId !== roomId) {
      removePlayerFromRoom(socket);
    }

    if (!rooms[roomId]) {
      const newPuzzle = generateRandomPuzzle();
      rooms[roomId] = { players: {}, puzzle: newPuzzle.puzzle, solution: newPuzzle.solution, host: null };
    }

    const room = rooms[roomId];
    socket.join(roomId);
    room.players[socket.id] = {
      userId,
      username,
      board: room.puzzle.map(row => [...row]),
      finished: false,
    };

    if (!room.host) {
      room.host = socket.id;
    }

    socket.data.roomId = roomId;
    socket.emit("joined_room", { roomId, host: room.host });
    socket.emit("game_state", { puzzle: room.puzzle, solution: room.solution, players: sanitizePlayers(room.players), host: room.host });
    socket.to(roomId).emit("player_joined", { players: sanitizePlayers(room.players), host: room.host });
    broadcastRoomsList();
  });

  socket.on("cell_update", ({ row, col, value }) => {
    if (value !== 0 && (value < 1 || value > 9)) return;
    const room = rooms[socket.data.roomId];
    if (!room) return;
    const player = room.players[socket.id];
    player.board[row][col] = value;
    socket.to(socket.data.roomId).emit("opponent_update", { userId: player.userId, row, col, value });
    // Broadcast player progress update
    const filled = countFilledCells(player.board);
    io.to(socket.data.roomId).emit("player_progress", { socketId: socket.id, username: player.username, filled });
    if (isSolved(player.board)) {
      player.finished = true;
      io.to(socket.data.roomId).emit("player_won", { username: player.username });
    }
  });

  socket.on("disconnect", () => {
    removePlayerFromRoom(socket);
  });

  socket.on("leave_room", () => {
    removePlayerFromRoom(socket);
    socket.emit("left_room");
    broadcastRoomsList();
  });

  socket.on("request_new_puzzle", ({ roomId }) => {
    const targetRoomId = roomId || socket.data.roomId;
    if (!targetRoomId || !rooms[targetRoomId]) {
      console.error("[sudoku] request_new_puzzle: invalid room", targetRoomId);
      return;
    }
    const room = rooms[targetRoomId];
    if (room.host !== socket.id) {
      console.error("[sudoku] request_new_puzzle: not host. currentHost:", room.host, "socketId:", socket.id);
      return;
    }

    console.log("[sudoku] request_new_puzzle: generating new puzzle");
    const newP = generateRandomPuzzle();
    room.puzzle = newP.puzzle;
    room.solution = newP.solution;
    for (const pid of Object.keys(room.players)) {
      room.players[pid].board = newP.puzzle.map(r => [...r]);
      room.players[pid].finished = false;
    }
    io.to(targetRoomId).emit("game_state", { puzzle: room.puzzle, solution: room.solution, players: sanitizePlayers(room.players), host: room.host });
  });

  socket.on("reveal_solution", ({ roomId }) => {
    const targetRoomId = roomId || socket.data.roomId;
    if (!targetRoomId || !rooms[targetRoomId]) {
      console.error("[sudoku] reveal_solution: invalid room", targetRoomId);
      return;
    }
    const room = rooms[targetRoomId];
    if (room.host !== socket.id) {
      console.error("[sudoku] reveal_solution: not host. currentHost:", room.host, "socketId:", socket.id);
      return;
    }

    console.log("[sudoku] reveal_solution: showing solution");
    for (const pid of Object.keys(room.players)) {
      room.players[pid].finished = true;
    }
    io.to(targetRoomId).emit("show_solution", { solution: room.solution });
  });

  socket.on("transfer_host", ({ newHostSocketId }) => {
    const roomId = socket.data.roomId;
    if (!roomId || !rooms[roomId]) return;
    const room = rooms[roomId];
    
    // Only current host can transfer
    if (room.host !== socket.id) return;
    
    // New host must exist in the room
    if (!room.players[newHostSocketId]) return;
    
    room.host = newHostSocketId;
    io.to(roomId).emit("host_transferred", { host: room.host });
  });
});

// ── Start ─────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
if (!process.env.DISCORD_CLIENT_ID) {
  console.warn("WARNING: DISCORD_CLIENT_ID is not set. The client will fail to initialize inside Discord.");
}

server.listen(PORT, "0.0.0.0", () => console.log(`Server running on port ${PORT}`));
