import { DiscordSDK } from "@discord/embedded-app-sdk";
import { io } from "socket.io-client";
import "./style.css";

const socket = io();
let myUserId = null;
let myBoard  = [];
let puzzle   = [];
let myUsername = null;
let sdk = null;

function isDiscordEmbed() {
  return new URLSearchParams(window.location.search).has("frame_id");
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
  const { access_token } = await fetch("/api/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  }).then(r => r.json());
  // console.log("[sudoku] Token fetched, access_token:", access_token ? "present" : "missing");

  setStatus("Authenticating...");
  const auth = await sdk.commands.authenticate({ access_token });
  const user = auth.user;
  // console.log("[sudoku] User:", user.username, "ID:", user.id);

  myUserId   = user.id;
  myUsername = user.username;
  document.getElementById("my-name").textContent = user.username;

  setStatus("Joining room...");
  socket.emit("join_room", {
    roomId:   sdk.instanceId,
    userId:   user.id,
    username: user.username,
  });
}

main().catch(err => {
  console.error(err);
  setStatus("Error: " + (err.message || err));
});

// ── Socket events ─────────────────────────────────────────────
socket.on("game_state", ({ puzzle: p, players }) => {
  puzzle  = p;
  myBoard = p.map(r => [...r]);
  renderMyBoard();
  validateAll();
  updateOpponent(players);
  document.getElementById("status").classList.add("hidden");
  showGame();
});

socket.on("player_joined", ({ players }) => updateOpponent(players));
socket.on("player_left",   ({ players }) => updateOpponent(players));

socket.on("opponent_update", ({ row, col, value }) => {
  const cells = document.getElementById("opp-board").querySelectorAll(".cell");
  const cell  = cells[row * 9 + col];
  if (cell) cell.value = value || "";
});

socket.on("player_won", ({ username }) => {
  showBanner(username === myUsername ? "🏆 You win!" : `🏆 ${username} wins!`);
});

// ── My board ──────────────────────────────────────────────────
function renderMyBoard() {
  const board = document.getElementById("my-board");
  board.innerHTML = "";
  for (let r = 0; r < 9; r++) {
    for (let c = 0; c < 9; c++) {
      const val   = puzzle[r][c];
      const input = document.createElement("input");
      input.type        = "text";
      input.maxLength   = 1;
      input.className   = "cell";
      input.dataset.row = r;
      input.dataset.col = c;
      if (val !== 0) {
        input.value         = val;
        input.dataset.given = "true";
        input.readOnly      = true;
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
  if (Array.isArray(puzzle) && Array.isArray(puzzle.solution) && puzzle.solution[r] && typeof puzzle.solution[r][c] !== 'undefined') {
    if (val === puzzle.solution[r][c]) {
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
  if (!others.length) return;
  const opp = others[0];
  document.getElementById("opp-name").textContent = opp.username;
  renderOppBoard(opp.board);
}

// New Game button handler: request new puzzle from server (REST), fallback to socket
const newGameBtn = document.getElementById("new-game");
if (newGameBtn) {
  newGameBtn.addEventListener("click", async () => {
    setStatus("Requesting new puzzle...");
    try {
      // Try up to 5 times to get a different puzzle
      let tries = 0;
      let got = false;
      while (tries < 5 && !got) {
        const resp = await fetch("/api/new-puzzle", { method: "POST" });
        if (resp.ok) {
          const data = await resp.json().catch(() => ({}));
          if (data && data.puzzle) {
            const newP = data.puzzle;
            if (!puzzlesEqual(puzzle, newP)) {
              puzzle = newP;
              myBoard = puzzle.map(r => [...r]);
              renderMyBoard();
              validateAll();
              setStatus("New puzzle loaded");
              socket.emit("new_game", { roomId: sdk && sdk.instanceId });
              got = true;
              break;
            }
          }
        }
        tries++;
      }
      if (!got) {
        // Fallback: ask server via socket (server should broadcast new game)
        socket.emit("request_new_puzzle", { roomId: sdk && sdk.instanceId });
        setStatus("Requested new puzzle via socket");
      }
    } catch (err) {
      console.error("[sudoku] New game request failed:", err);
      setStatus("Failed to get new puzzle");
    }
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
function showBanner(msg) {
  const b = document.getElementById("winner-banner");
  b.textContent = msg;
  b.classList.remove("hidden");
}