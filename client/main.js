import { DiscordSDK } from "@discord/embedded-app-sdk";
import { io } from "socket.io-client";
import "./style.css";

const socket = io();
let myUserId = null;
let myBoard  = [];
let puzzle   = [];
let currentSolution = null;
let myUsername = null;
let sdk = null;
let currentHost = null;
let allPlayers = {};
let mySocketId = null;
let myRoomId = null;
let currentTheme = localStorage.getItem("sudoku-theme") || "dark";

function isDiscordEmbed() {
  return new URLSearchParams(window.location.search).has("frame_id");
}

function getRoomFromQuery() {
  return new URLSearchParams(window.location.search).get("room");
}

async function main() {
  if (!isDiscordEmbed()) {
    setStatus(
      "This app must be opened from Discord Activity. " +
      "Do not open it directly in the browser."
    );
    return;
  }

  setStatus("Fetching config...");
  applyTheme(currentTheme);
  const configResp = await fetch("/api/config");
  const configData = await configResp.json().catch(() => ({}));
  if (!configResp.ok) {
    const err = configData && configData.error ? configData.error : `Status ${configResp.status}`;
    throw new Error("Server configuration error: " + err);
  }
  const { clientId } = configData;
  // console.log("[sudoku] fetched clientId:", clientId, "location.search:", location.search);
  const clientIdStr = clientId == null ? null : String((clientId && clientId.clientId) || clientId);
  // console.log("[sudoku] clientId (raw):", clientId, "clientIdStr:", clientIdStr, "(type:", typeof clientIdStr + ")");
  if (!clientIdStr) throw new Error("No client id provided by server");

  try {
    // console.log("[sudoku] About to call new DiscordSDK(", JSON.stringify(clientIdStr), ")");
    sdk = new DiscordSDK(clientIdStr);
    // console.log("[sudoku] DiscordSDK initialized successfully");
  } catch (e) {
    // console.error("[sudoku] DiscordSDK constructor error:", e.message, "clientIdStr:", clientIdStr);
    throw e;
  }

  setStatus("Waiting for SDK...");
  // console.log("[sudoku] Calling sdk.ready()");
  await sdk.ready();
  // console.log("[sudoku] sdk.ready() completed");

  setStatus("Authorizing...");
  // console.log("[sudoku] Calling sdk.commands.authorize()");
  const { code } = await sdk.commands.authorize({
    client_id: clientId,
    response_type: "code",
    state: "",
    prompt: "none",
    scope: ["identify", "guilds", "applications.commands"],
  });
  // console.log("[sudoku] sdk.commands.authorize() completed, code:", code);

  setStatus("Fetching token...");
  let tokenResp = await fetch("/api/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
  
  if (!tokenResp.ok) {
    console.warn("[sudoku] Token fetch failed, retrying...");
    await new Promise(r => setTimeout(r, 1000));
    tokenResp = await fetch("/api/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    });
  }
  
  if (!tokenResp.ok) {
    throw new Error("Token fetch failed: " + tokenResp.status);
  }
  
  const { access_token } = await tokenResp.json();
  // console.log("[sudoku] Token fetched, access_token:", access_token ? "present" : "missing");

  setStatus("Authenticating...");
  const auth = await sdk.commands.authenticate({ access_token });
  const user = auth.user;
  // console.log("[sudoku] User:", user.username, "ID:", user.id);

  myUserId   = user.id;
  myUsername = user.username;
  document.getElementById("my-name").textContent = user.username;

  const roomFromQuery = getRoomFromQuery();
  if (roomFromQuery) {
    joinRoom(roomFromQuery);
  } else {
    setStatus("Choose a room or create one.");
    socket.emit("list_rooms");
  }
}

socket.on("connect", () => {
  mySocketId = socket.id;
  console.log("[sudoku] socket connected", mySocketId);
  updateButtonStates();
});

socket.on("disconnect", (reason) => {
  console.warn("[sudoku] socket disconnected", reason);
  setStatus("Disconnected from the server. Reconnect to continue.");
});

socket.on("connect_error", (err) => {
  console.error("[sudoku] socket connect_error", err);
});

main().catch(err => {
  console.error(err);
  setStatus("Error: " + (err.message || err));
});

// ── Socket events ─────────────────────────────────────────────
socket.on("game_state", ({ puzzle: p, solution, players, host }) => {
  puzzle  = p;
  currentSolution = solution || currentSolution;
  allPlayers = players;
  const myPlayer = allPlayers[mySocketId];
  if (myPlayer && Array.isArray(myPlayer.board)) {
    myBoard = myPlayer.board.map(row => [...row]);
  } else {
    myBoard = p.map(r => [...r]);
  }
  // Initialize filled cell count for all players
  for (const [socketId, player] of Object.entries(allPlayers)) {
    if (!player.filled) {
      player.filled = countFilledCells(player.board);
    }
  }
  currentHost = host;
  renderMyBoard();
  validateAll();
  updateOpponent(players);
  updateSidePanel();
  updateButtonStates();
  document.getElementById("status").classList.add("hidden");
  showGame();
});

socket.on("player_joined", ({ players, host }) => {
  allPlayers = players;
  currentHost = host;
  updateOpponent(players);
  updateSidePanel();
  updateButtonStates();
});

socket.on("show_solution", ({ solution }) => {
  if (!Array.isArray(solution)) return;
  currentSolution = solution;
  puzzle = solution;
  myBoard = solution.map(r => [...r]);
  for (const player of Object.values(allPlayers)) {
    player.finished = true;
  }
  renderMyBoard();
  renderOppBoard(solution);
  updateSidePanel();
  updateButtonStates();
  showBanner("All players lost — solution revealed.", solution);
});

socket.on("player_left", ({ players, host }) => {
  allPlayers = players;
  currentHost = host;
  updateOpponent(players);
  updateSidePanel();
  updateButtonStates();
});

socket.on("left_room", () => {
  handleLeftRoom();
});

socket.on("host_transferred", ({ host }) => {
  currentHost = host;
  updateSidePanel();
  updateButtonStates();
});

socket.on("player_progress", ({ socketId, username, filled }) => {
  if (allPlayers[socketId]) {
    allPlayers[socketId].filled = filled;
    updateSidePanel();
  }
});

socket.on("opponent_update", ({ row, col, value }) => {
  const cells = document.getElementById("opp-board").querySelectorAll(".cell");
  const cell  = cells[row * 9 + col];
  if (cell) cell.value = value || "";
});

socket.on("player_won", ({ username }) => {
  showBanner(username === myUsername ? "🏆 You win!" : `🏆 ${username} wins!`);
});

socket.on("joined_room", ({ roomId }) => {
  myRoomId = roomId;
  hideLobby();
  setStatus(`Joined room ${roomId}`);
  updateRoomBadge();
  updateButtonStates();
});

// ── My board ──────────────────────────────────────────────────
function renderMyBoard() {
  const board = document.getElementById("my-board");
  board.innerHTML = "";
  for (let r = 0; r < 9; r++) {
    for (let c = 0; c < 9; c++) {
      const val   = myBoard[r][c];
      const input = document.createElement("input");
      input.type        = "text";
      input.maxLength   = 1;
      input.className   = "cell";
      input.dataset.row = r;
      input.dataset.col = c;
      if (puzzle[r][c] !== 0) {
        input.value         = puzzle[r][c];
        input.dataset.given = "true";
        input.readOnly      = true;
      } else if (val !== 0) {
        input.value = val;
      }
      input.addEventListener("input", onCellInput);
      board.appendChild(input);
    }
  }
}

function onCellInput(e) {
  const input = e.target;
  const r     = +input.dataset.row;
  const c     = +input.dataset.col;
  const raw   = input.value.replace(/[^1-9]/g, "");
  const val   = raw ? +raw : 0;
  input.value   = val || "";
  myBoard[r][c] = val;
  // Validate this move and update classes for the whole board
  validateAll();
  socket.emit("cell_update", { row: r, col: c, value: val });
}

function validateAll() {
  for (let rr = 0; rr < 9; rr++) {
    for (let cc = 0; cc < 9; cc++) {
      validateCell(rr, cc);
    }
  }
}

function validateCell(r, c) {
  const boardEl = document.getElementById("my-board");
  if (!boardEl) return;
  const cells = boardEl.querySelectorAll(".cell");
  const idx = r * 9 + c;
  const input = cells[idx];
  if (!input) return;
  // do not validate given cells
  if (input.dataset.given === "true") {
    input.classList.remove("wrong");
    input.classList.remove("correct");
    return;
  }
  input.classList.remove("wrong");
  input.classList.remove("correct");
  const val = myBoard[r][c];
  if (!val) return;
  // If server provided a solution object, prefer exact check
  if (Array.isArray(currentSolution) && currentSolution[r] && typeof currentSolution[r][c] !== 'undefined') {
    if (val === currentSolution[r][c]) {
      input.classList.add('correct');
    } else {
      input.classList.add('wrong');
    }
    return;
  }
  // Rule-based validation: check row, col, box for duplicates
  for (let cc = 0; cc < 9; cc++) {
    if (cc !== c && myBoard[r][cc] === val) {
      input.classList.add('wrong');
      return;
    }
  }
  for (let rr = 0; rr < 9; rr++) {
    if (rr !== r && myBoard[rr][c] === val) {
      input.classList.add('wrong');
      return;
    }
  }
  const br = Math.floor(r / 3) * 3;
  const bc = Math.floor(c / 3) * 3;
  for (let rr = br; rr < br + 3; rr++) {
    for (let cc = bc; cc < bc + 3; cc++) {
      if ((rr !== r || cc !== c) && myBoard[rr][cc] === val) {
        input.classList.add('wrong');
        return;
      }
    }
  }
  // no conflicts
  input.classList.add('correct');
}

// ── Opponent board ────────────────────────────────────────────
function renderOppBoard(board) {
  const el = document.getElementById("opp-board");
  el.innerHTML = "";
  for (let r = 0; r < 9; r++) {
    for (let c = 0; c < 9; c++) {
      const input     = document.createElement("input");
      input.type      = "text";
      input.className = "cell";
      input.readOnly  = true;
      input.value     = board[r][c] || "";
      el.appendChild(input);
    }
  }
}

function updateOpponent(players) {
  const others = Object.values(players).filter(p => p.userId !== myUserId);
  if (others.length) {
    const opp = others[0];
    document.getElementById("opp-name").textContent = opp.username;
    renderOppBoard(opp.board);
  } else {
    document.getElementById("opp-name").textContent = "Solo";
    renderEmptyBoard();
  }
}

function renderEmptyBoard() {
  const el = document.getElementById("opp-board");
  el.innerHTML = "";
  for (let r = 0; r < 9; r++) {
    for (let c = 0; c < 9; c++) {
      const input = document.createElement("input");
      input.type = "text";
      input.className = "cell";
      input.readOnly = true;
      input.value = "";
      input.style.opacity = "0.3";
      el.appendChild(input);
    }
  }
}

function showLobby() {
  document.getElementById("lobby").classList.remove("hidden");
}

function hideLobby() {
  document.getElementById("lobby").classList.add("hidden");
}

function hideGame() {
  document.getElementById("game").classList.add("hidden");
}

function leaveRoom() {
  if (!myRoomId) return;
  socket.emit("leave_room");
  handleLeftRoom();
}

function handleLeftRoom() {
  myRoomId = null;
  allPlayers = {};
  currentHost = null;
  puzzle = [];
  currentSolution = null;
  myBoard = [];
  updateButtonStates();
  hideGame();
  showLobby();
  document.getElementById("winner-banner").classList.add("hidden");
  setStatus("Left the room. Choose another room or create one.");
}

function joinRoom(roomId) {
  if (!roomId) return;
  setStatus(`Joining room ${roomId}...`);
  socket.emit("join_room", {
    roomId,
    userId: myUserId,
    username: myUsername,
  });
}

function updateRoomsList(rooms) {
  const container = document.getElementById("room-list");
  container.innerHTML = "";
  if (!rooms || !rooms.length) {
    container.textContent = "No rooms yet. Create one to start playing.";
    return;
  }

  rooms.forEach(room => {
    const card = document.createElement("div");
    card.className = "room-card";
    card.innerHTML = `
      <div class="room-title">${room.roomId}</div>
      <div class="room-meta">
        <span>${room.players} player${room.players === 1 ? "" : "s"}</span>
        <span>${room.host ? `Host: ${room.host}` : "Waiting for host"}</span>
      </div>
      <button class="join-room-btn" data-room-id="${room.roomId}">${room.roomId === myRoomId ? "Joined" : "Join"}</button>
    `;
    container.appendChild(card);
  });

  container.querySelectorAll(".join-room-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const roomId = btn.dataset.roomId;
      if (!roomId || roomId === myRoomId) return;
      joinRoom(roomId);
    });
  });
}

// ── Side panel and host management ────────────────────────────
function countFilledCells(board) {
  let count = 0;
  for (let r = 0; r < 9; r++) {
    for (let c = 0; c < 9; c++) {
      if (board[r][c] !== 0) count++;
    }
  }
  return count;
}

function updateSidePanel() {
  // Update host info
  if (currentHost && allPlayers[currentHost]) {
    const hostPlayer = allPlayers[currentHost];
    document.getElementById("host-name").textContent = hostPlayer.username;
    const hostBadge = document.getElementById("host-badge");
    if (currentHost === mySocketId) {
      hostBadge.textContent = "YOU";
      hostBadge.style.background = "#6bffa0";
      hostBadge.style.color = "#1a1a2e";
    } else {
      hostBadge.textContent = "HOSTING";
      hostBadge.style.background = "#ffd700";
      hostBadge.style.color = "#1a1a2e";
    }
  }

  // Update player progress
  const progressContainer = document.getElementById("players-progress");
  progressContainer.innerHTML = "";
  
  for (const [socketId, player] of Object.entries(allPlayers)) {
    const filled = player.filled || countFilledCells(player.board);
    const percentage = (filled / 81) * 100;
    const isMe = socketId === mySocketId;
    const isHost = socketId === currentHost;
    
    const progressItem = document.createElement("div");
    progressItem.className = "player-progress-item";
    if (isMe) progressItem.classList.add("is-me");
    if (isHost) progressItem.classList.add("is-host");
    
    const isCurrentUserHost = currentHost === mySocketId;
    const canTransferHost = isCurrentUserHost && !isMe;
    
    progressItem.innerHTML = `
      <div class="player-progress-header">
        <div class="player-name">${player.username}${isMe ? " (You)" : ""}</div>
        <div class="player-status">${player.finished ? "✓ Complete" : ""}</div>
      </div>
      <div class="progress-bar-container">
        <div class="progress-bar" style="width: ${percentage}%">
          ${Math.round(percentage)}%
        </div>
      </div>
      <div class="progress-text">
        <span>${filled} / 81 cells</span>
        ${canTransferHost ? `<button class="make-host-btn" data-socket-id="${socketId}" style="background:none;border:none;color:#ffd700;cursor:pointer;padding:0;font-size:0.75rem;font-weight:bold;">Make Host</button>` : ""}
      </div>
    `;
    
    progressContainer.appendChild(progressItem);
  }

  // Add event listeners for make host buttons
  document.querySelectorAll(".make-host-btn").forEach(btn => {
    btn.addEventListener("click", (e) => {
      const newHostSocketId = e.target.dataset.socketId;
      socket.emit("transfer_host", { newHostSocketId });
    });
  });
}

function updateButtonStates() {
  const isHost = currentHost === mySocketId;
  const restartBtn = document.getElementById("restart-btn");
  const showSolutionBtn = document.getElementById("show-solution-btn");
  
  if (restartBtn) {
    if (myRoomId && isHost) {
      restartBtn.classList.remove("hidden");
      restartBtn.title = "Restart game for all players in this room";
    } else {
      restartBtn.classList.add("hidden");
    }
  }

  if (showSolutionBtn) {
    if (myRoomId && isHost) {
      showSolutionBtn.classList.remove("hidden");
      showSolutionBtn.title = "Reveal the solution and end the game for everyone";
    } else {
      showSolutionBtn.classList.add("hidden");
    }
  }
  if (leaveBtn) {
    if (myRoomId) {
      leaveBtn.classList.remove("hidden");
      leaveBtn.title = "Leave your current room";
    } else {
      leaveBtn.classList.add("hidden");
    }
  }}

let confirmResolver = null;
function showConfirmDialog(message) {
  const dialog = document.getElementById("confirm-dialog");
  const text = document.getElementById("confirm-text");
  const yes = document.getElementById("confirm-yes");
  const no = document.getElementById("confirm-no");

  text.textContent = message;
  dialog.classList.remove("hidden");

  return new Promise((resolve) => {
    confirmResolver = resolve;

    const cleanup = () => {
      dialog.classList.add("hidden");
      yes.onclick = null;
      no.onclick = null;
      confirmResolver = null;
    };

    yes.onclick = () => {
      cleanup();
      resolve(true);
    };

    no.onclick = () => {
      cleanup();
      resolve(false);
    };
  });
}

const createRoomBtn = document.getElementById("create-room");
const newRoomInput = document.getElementById("new-room-id");
const themeToggleBtn = document.getElementById("theme-toggle");
const leaveBtn = document.getElementById("leave-btn");
if (createRoomBtn) {
  createRoomBtn.addEventListener("click", () => {
    const requestedRoom = newRoomInput.value.trim();
    const roomId = requestedRoom || `room-${Math.random().toString(36).slice(2, 7)}`;
    joinRoom(roomId);
  });
}
if (themeToggleBtn) {
  themeToggleBtn.addEventListener("click", () => toggleTheme());
}
if (leaveBtn) {
  leaveBtn.addEventListener("click", () => leaveRoom());
}

const restartBtn = document.getElementById("restart-btn");
const showSolutionBtn = document.getElementById("show-solution-btn");
if (restartBtn) {
  restartBtn.addEventListener("click", async () => {
    console.log("[sudoku] Restart button clicked");
    if (!myRoomId) {
      setStatus("Not in a room yet.");
      return;
    }
    if (!socket.connected) {
      setStatus("Socket not connected. Refresh the page.");
      return;
    }
    const ok = await showConfirmDialog("Restart the game for everyone in this room? This will reset progress and generate a new puzzle.");
    if (!ok) return;
    
    restartBtn.disabled = true;
    restartBtn.textContent = "Restarting...";
    setStatus("Generating new puzzle...");
    
    try {
      const body = { roomId: myRoomId };
      console.log("[sudoku] Sending restart request to /api/new-puzzle", body);
      const resp = await fetch("/api/new-puzzle", { method: "POST", headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      console.log("[sudoku] /api/new-puzzle response status:", resp.status);
      
      if (resp.ok) {
        const data = await resp.json().catch(() => ({}));
        if (data && data.puzzle) {
          console.log("[sudoku] Restart successful");
          puzzle = data.puzzle;
          currentSolution = data.solution || currentSolution;
          myBoard = puzzle.map(r => [...r]);
          renderMyBoard();
          validateAll();
          setStatus("✓ Puzzle restarted for all players!");
          restartBtn.textContent = "Restart Game";
          return;
        }
      }
      console.log("[sudoku] /api/new-puzzle response not ok, falling back to socket");
      socket.emit("request_new_puzzle", { roomId: myRoomId });
      setStatus("Sent restart request via socket...");
    } catch (err) {
      console.error('[sudoku] restart failed', err);
      setStatus('Failed to restart: ' + err.message);
    } finally {
      restartBtn.disabled = false;
      restartBtn.textContent = "Restart Game";
    }
  });
}

if (showSolutionBtn) {
  showSolutionBtn.addEventListener("click", async () => {
    console.log("[sudoku] Show Solution button clicked");
    if (!myRoomId) {
      setStatus("Not in a room yet.");
      return;
    }
    if (!socket.connected) {
      setStatus("Socket not connected. Refresh the page.");
      return;
    }
    const ok = await showConfirmDialog("Reveal the full solution and finish the game as lost for everyone in the room?");
    if (!ok) return;
    
    showSolutionBtn.disabled = true;
    showSolutionBtn.textContent = "Revealing...";
    console.log("[sudoku] Emitting reveal_solution", { roomId: myRoomId });
    socket.emit("reveal_solution", { roomId: myRoomId });
    setStatus("Revealing solution...");
    
    setTimeout(() => {
      showSolutionBtn.disabled = false;
      showSolutionBtn.textContent = "Show Solution";
    }, 2000);
  });
}

function puzzlesEqual(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  for (let r = 0; r < 9; r++) {
    for (let c = 0; c < 9; c++) {
      if ((a[r] && a[r][c]) !== (b[r] && b[r][c])) return false;
    }
  }
  return true;
}

// ── UI helpers ────────────────────────────────────────────────
function showGame()      { document.getElementById("game").classList.remove("hidden"); }
function setStatus(msg)  { const el = document.getElementById("status"); if (el) el.textContent = msg; }
function updateRoomBadge() {
  const badge = document.getElementById("room-badge");
  if (!badge) return;
  if (myRoomId) {
    badge.textContent = `Room: ${myRoomId}`;
    badge.classList.remove("hidden");
  } else {
    badge.classList.add("hidden");
  }
}

function applyTheme(theme) {
  currentTheme = theme;
  if (theme === "light") {
    document.body.classList.add("light-theme");
  } else {
    document.body.classList.remove("light-theme");
  }
  localStorage.setItem("sudoku-theme", theme);
  const toggle = document.getElementById("theme-toggle");
  if (toggle) toggle.textContent = theme === "light" ? "Dark Mode" : "Light Mode";
}

function toggleTheme() {
  applyTheme(currentTheme === "light" ? "dark" : "light");
}

function showBanner(msg, solution) {
  const isHost = currentHost === mySocketId;
  const b = document.getElementById("winner-banner");
  const solutionHtml = Array.isArray(solution)
    ? `
      <div class="solution-preview">
        <div class="solution-title">Solution Preview</div>
        <div class="banner-board">
          ${solution.map(row => `
            <div class="banner-row">
              ${row.map(cell => `<div class="banner-cell">${cell || ""}</div>`).join("")}
            </div>
          `).join("")}
        </div>
      </div>`
    : "";

  b.innerHTML = `
    <div class="content">
      <div class="msg">${msg}</div>
      ${solutionHtml}
      <div id="controls">
        <button id="share-btn" title="Share result">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.03-.47-.09-.7l7.02-4.11c.54.5 1.25.82 2.07.82 1.66 0 3-1.34 3-3S19.66 2 18 2s-3 1.34-3 3c0 .24.04.47.09.7L8.07 9.81C7.53 9.31 6.82 9 6 9c-1.66 0-3 1.34-3 3s1.34 3 3 3c.82 0 1.53-.31 2.07-.81l7.12 4.17c-.05.2-.09.41-.09.62 0 1.66 1.34 3 3 3s3-1.34 3-3-1.34-2.92-3-2.92z"></path></svg>
          Share
        </button>
        <button id="restart-banner-btn" class="${isHost ? "" : "hidden"}" title="Restart the game for the room">Restart Game</button>
        <button id="leave-banner-btn" title="Leave this room">Leave Room</button>
      </div>
    </div>`;
  b.classList.remove("hidden");
  const shareBtn = document.getElementById("share-btn");
  const restartBannerBtn = document.getElementById("restart-banner-btn");
  const leaveBannerBtn = document.getElementById("leave-banner-btn");

  if (shareBtn) {
    shareBtn.addEventListener("click", async () => {
      try {
        const roomLink = myRoomId
          ? `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(myRoomId)}`
          : window.location.href;
        const responseText = `${msg}\n${roomLink}`;
        if (navigator.clipboard) {
          await navigator.clipboard.writeText(responseText);
          setStatus('Result copied to clipboard. Paste into chat or notes.');
        } else {
          const textArea = document.createElement('textarea');
          textArea.value = responseText;
          document.body.appendChild(textArea);
          textArea.select();
          document.execCommand('copy');
          document.body.removeChild(textArea);
          setStatus('Result copied to clipboard.');
        }
      } catch (err) {
        console.error('Share failed', err);
        setStatus('Unable to copy result.');
      }
    });
  }

  if (restartBannerBtn) {
    restartBannerBtn.addEventListener("click", async () => {
      const isHost = currentHost === mySocketId;
      if (!isHost) return;
      const ok = await showConfirmDialog("Restart the game for everyone in this room? This will reset progress and generate a new puzzle.");
      if (!ok) return;
      restartBannerBtn.disabled = true;
      restartBannerBtn.textContent = "Restarting...";
      socket.emit("request_new_puzzle", { roomId: myRoomId });
      setStatus("Restarting game...");
      setTimeout(() => {
        restartBannerBtn.disabled = false;
        restartBannerBtn.textContent = "Restart Game";
      }, 2000);
    });
  }

  if (leaveBannerBtn) {
    leaveBannerBtn.addEventListener("click", () => {
      leaveRoom();
    });
  }
}

async function generateShareImage(title) {
  const width = 900;
  const height = 600;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  // background
  ctx.fillStyle = '#0f1724';
  ctx.fillRect(0,0,width,height);
  // title
  ctx.fillStyle = '#ffd700';
  ctx.font = '28px sans-serif';
  ctx.fillText(title, 24, 48);

  // draw two boards side by side
  const boardSize = 360;
  const marginTop = 80;
  const gap = 40;
  const leftX = 60;
  const rightX = leftX + boardSize + gap;

  function drawBoardAt(x, y, board) {
    const cell = boardSize / 9;
    // background
    ctx.fillStyle = '#16213e';
    ctx.fillRect(x-4, y-4, boardSize+8, boardSize+8);
    // grid
    for (let r=0;r<=9;r++){
      ctx.beginPath();
      ctx.lineWidth = (r%3===0)?2:1;
      ctx.strokeStyle = '#aaa';
      ctx.moveTo(x, y + r*cell);
      ctx.lineTo(x + boardSize, y + r*cell);
      ctx.stroke();
    }
    for (let c=0;c<=9;c++){
      ctx.beginPath();
      ctx.lineWidth = (c%3===0)?2:1;
      ctx.strokeStyle = '#aaa';
      ctx.moveTo(x + c*cell, y);
      ctx.lineTo(x + c*cell, y + boardSize);
      ctx.stroke();
    }
    // numbers
    ctx.font = `${Math.floor(cell*0.6)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let r=0;r<9;r++) for (let c=0;c<9;c++){
      const v = (board && board[r])? board[r][c] : 0;
      if (!v) continue;
      const cx = x + c*cell + cell/2;
      const cy = y + r*cell + cell/2;
      ctx.fillStyle = '#ffffff';
      ctx.fillText(String(v), cx, cy);
    }
  }

  // draw player's board on left, opponent on right (use puzzle for base)
  drawBoardAt(leftX, marginTop, myBoard);
  drawBoardAt(rightX, marginTop, (function(){
    // pick any opponent board or empty
    const oppEl = document.getElementById('opp-name');
    // build a simple board from DOM if available
    const oppBoard = [];
    const oppCells = document.getElementById('opp-board')?.querySelectorAll('.cell') || [];
    if (oppCells.length === 81) {
      for (let r=0;r<9;r++){ const row = []; for (let c=0;c<9;c++){ const val = oppCells[r*9+c].value; row.push(val?+val:0);} oppBoard.push(row);} return oppBoard;
    }
    return puzzle;
  })());

  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}