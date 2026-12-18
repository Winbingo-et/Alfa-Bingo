// ==================== ALFA BINGO SERVER ====================
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const crypto = require('crypto');
const Database = require('better-sqlite3');

const CONFIG = {
  PORT: process.env.SERVER_PORT || process.env.PORT || 3000,
  BOT_TOKEN: process.env.BOT_TOKEN || 'PUT_YOUR_BOT_TOKEN_HERE',
  MAX_NUMBER: 100,
  DRAW_INTERVAL: 5500,
  ROUND_COUNTDOWN: 45,
  STAKE_OPTIONS: [10, 20, 50, 100],
  MIN_DEPOSIT: 10,
  MIN_WITHDRAWAL: 50,
  PRIZE_MULTIPLIER: 5,
  RECEIVER_NUMBER: '0996775367',
  RECEIVER_NAME: 'Daniel Yimer',
  USER_NAME: 'Dani@',
  USER_PHONE: '0996775367'
};

// ==================== 🗄️ DATABASE ====================
const db = new Database('bingo.db');
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    user_id TEXT PRIMARY KEY,
    username TEXT,
    first_name TEXT,
    wallet REAL DEFAULT 0,
    stake REAL DEFAULT 10,
    created_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT,
    type TEXT,
    amount REAL,
    description TEXT,
    created_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS deposits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT,
    sms TEXT,
    amount REAL,
    status TEXT DEFAULT 'approved',
    created_at INTEGER
  );
`);

const ensureUser = (userId, username = '', firstName = '') => {
  const row = db.prepare('SELECT * FROM users WHERE user_id=?').get(userId);
  if (!row) {
    db.prepare(
      'INSERT INTO users (user_id, username, first_name, wallet, stake, created_at) VALUES (?,?,?,?,?,?)'
    ).run(userId, username, firstName, 0.0, 10.0, Date.now());
  }
};

const getUser = (userId) => db.prepare('SELECT * FROM users WHERE user_id=?').get(userId);

const updateWallet = (userId, delta) => {
  db.prepare('UPDATE users SET wallet = wallet + ? WHERE user_id=?').run(delta, userId);
};

const addTransaction = (userId, type, amount, description) => {
  db.prepare(
    'INSERT INTO transactions (user_id, type, amount, description, created_at) VALUES (?,?,?,?,?)'
  ).run(userId, type, amount, description, Date.now());
};

const getTransactions = (userId) =>
  db.prepare('SELECT * FROM transactions WHERE user_id=? ORDER BY id DESC LIMIT 50').all(userId);

// ==================== 🔐 TELEGRAM VERIFY ====================
function verifyTelegramInitData(initData) {
  try {
    const params = new URLSearchParams(initData);
    const hash = params.get('hash');
    if (!hash) return null;
    params.delete('hash');

    const dataCheckString = [...params.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join('\n');

    const secretKey = crypto.createHmac('sha256', 'WebAppData').update(CONFIG.BOT_TOKEN).digest();
    const calculatedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

    if (calculatedHash !== hash) return null;
    const userJson = params.get('user');
    return userJson ? JSON.parse(userJson) : null;
  } catch (e) {
    return null;
  }
}

// ==================== 🎮 GAME STATE ====================
const gameState = {
  status: 'waiting',
  called: [],
  latest: null,
  countdown: CONFIG.ROUND_COUNTDOWN,
  roundId: 0,
  players: {},
  winner: null
};

function createCard() {
  const nums = [];
  const ranges = [[1,15],[16,30],[31,45],[46,60],[61,75]];
  for (const [min, max] of ranges) {
    const pool = [];
    for (let n = min; n <= max; n++) pool.push(n);
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    for (let row = 0; row < 5; row++) nums.push(pool[row]);
  }
  nums[12] = 'FREE';
  return { numbers: nums, marked: [12] };
}

function createCards() {
  return [createCard(), createCard()];
}

// ==================== 🌐 EXPRESS + SOCKET.IO ====================
const app = express();
app.use(cors());
app.use(express.json());

// 👇 የፊት ገጹ ኮድ በዚህ ውስጥ ተካትቷል
const INDEX_HTML = `<!DOCTYPE html>
<html lang="am">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
<title>ALFA BINGO</title>
<script src="https://telegram.org/js/telegram-web-app.js"></script>
<script src="https://cdn.socket.io/4.7.5/socket.io.min.js"></script>
<style>
  * { margin:0; padding:0; box-sizing:border-box; font-family:'Segoe UI',system-ui,sans-serif; -webkit-tap-highlight-color:transparent; }
  body { background:#0d0b1a; color:#fff; min-height:100vh; display:flex; flex-direction:column; overflow-x:hidden; font-size:13px; }
  .screen { display:none; flex-direction:column; min-height:100vh; }
  .screen.active { display:flex; }
  .topbar { display:flex; align-items:center; justify-content:space-between; padding:8px 12px; background:#15132a; border-bottom:1px solid #2a2748; flex-shrink:0; }
  .topbar .title { font-size:17px; font-weight:800; letter-spacing:0.5px; background:linear-gradient(90deg,#ffd700,#ff6ec7,#00e5ff); -webkit-background-clip:text; background-clip:text; color:transparent; }
  .topbar .icons { display:flex; gap:14px; font-size:18px; color:#aaa; }
  .wallet-row { display:grid; grid-template-columns:1fr 1fr 1fr; gap:6px; padding:6px 10px; background:#15132a; border-bottom:1px solid #2a2748; font-size:11px; flex-shrink:0; }
  .wallet-row .item { text-align:center; }
  .wallet-row .label { color:#888; font-size:10px; }
  .wallet-row .value { font-weight:700; font-size:13px; cursor:pointer; }
  .green { color:#00e676; } .gold { color:#ffd700; } .blue { color:#4fc3f7; }
  .info-row { display:flex; align-items:center; gap:6px; padding:6px 10px; background:#1a1730; border-bottom:1px solid #2a2748; font-size:11px; flex-wrap:wrap; flex-shrink:0; }
  .info-row .pill { background:#2a2748; padding:4px 9px; border-radius:10px; display:flex; align-items:center; gap:4px; white-space:nowrap; }
  .info-row .pill.warn { background:#3d1a1a; color:#ff6b6b; }
  .info-row .pill.win { background:#3d2a00; color:#ffd700; }
  .info-row .pill.prize { background:#1a3d2a; color:#00e676; }
  .number-grid { display:grid; grid-template-columns:repeat(10,1fr); gap:3px; padding:6px 8px; background:#0d0b1a; }
  .num-cell { aspect-ratio:1; display:flex; align-items:center; justify-content:center; background:#1e1b36; border-radius:6px; font-size:11px; font-weight:600; color:#ddd; border:1px solid #2a2748; transition:0.2s; }
  .num-cell.called { background:#b71c1c; color:#fff; border-color:#e53935; }
  .num-cell.latest { background:#00e676; color:#000; border-color:#00e676; box-shadow:0 0 10px #00e676; animation:pulse 1s infinite; }
  @keyframes pulse { 0%,100% { box-shadow:0 0 6px #00e676; } 50% { box-shadow:0 0 16px #00e676; } }
  .preview-area { display:flex; gap:8px; padding:8px; background:#15132a; border-top:1px solid #2a2748; overflow-x:auto; }
  .mini-card { flex:0 0 46%; background:#1a1730; border-radius:12px; padding:6px; border:1px solid #2a2748; cursor:pointer; }
  .mini-card.active { border-color:#00e676; box-shadow:0 0 10px #00e67655; }
  .mini-card h4 { font-size:11px; text-align:center; color:#ffd700; margin-bottom:4px; }
  .mini-head { display:grid; grid-template-columns:repeat(5,1fr); gap:2px; margin-bottom:3px; }
  .mini-head span { text-align:center; font-size:9px; font-weight:800; color:#fff; padding:2px 0; border-radius:3px; }
  .mini-grid { display:grid; grid-template-columns:repeat(5,1fr); gap:2px; }
  .mini-grid div { aspect-ratio:1; display:flex; align-items:center; justify-content:center; background:#252247; border-radius:3px; font-size:8px; font-weight:600; color:#ccc; }
  .mini-grid div.marked { background:#43a047; color:#fff; }
  .mini-grid div.free { background:#00bcd4; color:#000; font-size:7px; }
  .lobby-actions { display:flex; gap:8px; padding:8px; background:#15132a; border-top:1px solid #2a2748; flex-shrink:0; }
  .lobby-actions button { flex:1; padding:12px; border:none; border-radius:10px; font-weight:800; font-size:13px; cursor:pointer; }
  .btn-deposit { background:#00c853; color:#000; }
  .btn-prize { background:linear-gradient(90deg,#ffd700,#ff8c00); color:#1a0033; }
  .game-top { display:grid; grid-template-columns:1fr 1fr 1fr 1fr; gap:6px; padding:8px; background:#15132a; border-bottom:1px solid #2a2748; flex-shrink:0; }
  .game-top .box { background:#1e1b36; border-radius:8px; padding:5px; text-align:center; font-size:10px; border:1px solid #2a2748; }
  .game-top .box b { display:block; font-size:13px; color:#ffd700; margin-top:2px; }
  .game-top .muted { background:#e53935; color:#fff; font-weight:700; border-radius:8px; display:flex; align-items:center; justify-content:center; position:relative; font-size:10px; cursor:pointer; }
  .game-top .muted .badge { position:absolute; top:-6px; right:-4px; background:#fff; color:#e53935; font-size:9px; font-weight:900; border-radius:50%; width:16px; height:16px; display:flex; align-items:center; justify-content:center; }
  .game-layout { flex:1; display:flex; gap:8px; padding:8px; background:#0d0b1a; align-items:flex-start; overflow-y:auto; }
  .columns-area { flex:0 0 36%; display:flex; flex-direction:column; background:#15132a; border-radius:12px; padding:5px; border:1px solid #2a2748; align-self:stretch; }
  .col-head { display:grid; grid-template-columns:repeat(5,1fr); gap:3px; margin-bottom:4px; flex-shrink:0; }
  .col-head span { text-align:center; font-size:11px; font-weight:800; color:#fff; padding:4px 0; border-radius:4px; }
  .hB{background:#d32f2f}.hI{background:#f9a825}.hN{background:#388e3c}.hG{background:#1976d2}.hO{background:#7b1fa2}
  .cols-grid { display:grid; grid-template-columns:repeat(5,1fr); grid-auto-rows:1fr; gap:3px; flex:1; }
  .col-cell { display:flex; align-items:center; justify-content:center; background:#1e1b36; border-radius:4px; font-size:10px; font-weight:700; color:#aaa; border:1px solid #232040; min-height:22px; }
  .col-cell.called { background:#43a047; color:#fff; }
  .col-cell.latest { background:#e53935; color:#fff; box-shadow:0 0 8px #e53935; }
  .active-card-area { flex:1; display:flex; flex-direction:column; gap:8px; min-width:0; }
  .recent-calls { display:flex; gap:4px; padding:6px; background:#15132a; border-radius:10px; border:1px solid #2a2748; overflow-x:auto; min-height:44px; scroll-behavior:smooth; flex-shrink:0; }
  .recent-calls span { min-width:36px; height:30px; border-radius:6px; display:flex; align-items:center; justify-content:center; font-size:12px; font-weight:800; color:#fff; background:#252247; flex-shrink:0; }
  .recent-calls span.latest { background:#1976d2; box-shadow:0 0 8px #1976d2; animation:slideIn 0.6s ease-out; }
  @keyframes slideIn { from { transform:translateX(-30px) scale(0.6); opacity:0; } to { transform:translateX(0) scale(1); opacity:1; } }
  .recent-calls span.green { background:#43a047; }
  .recent-calls span.purple { background:#7b1fa2; }
  .recent-calls span.gold { background:#f9a825; color:#000; }
  .latest-call-area { display:flex; align-items:center; justify-content:center; gap:10px; padding:8px; background:#15132a; border-radius:12px; border:1px solid #2a2748; flex-shrink:0; }
  .ring-wrap { position:relative; width:60px; height:60px; display:flex; align-items:center; justify-content:center; }
  .ring-svg { position:absolute; top:0; left:0; width:60px; height:60px; transform:rotate(-90deg); }
  .ring-bg { fill:none; stroke:#2a2748; stroke-width:5; }
  .ring-fg { fill:none; stroke:#00e676; stroke-width:5; stroke-linecap:round; transition:stroke-dashoffset 0.1s linear; }
  .latest-number { font-size:22px; font-weight:900; color:#fff; text-shadow:0 0 14px #00e676; z-index:1; }
  .latest-label { font-size:10px; color:#888; text-transform:uppercase; letter-spacing:1px; }
  .switches { display:flex; gap:10px; padding:4px 6px; font-size:10px; align-items:center; background:#15132a; border-radius:8px; border:1px solid #2a2748; flex-shrink:0; }
  .switches label { display:flex; align-items:center; gap:4px; }
  .switches input { accent-color:#00e676; }
  .cards-column { display:flex; flex-direction:column; gap:8px; }
  .main-card-wrap { background:#15132a; border-radius:12px; padding:6px; border:2px solid #2a2748; display:flex; flex-direction:column; cursor:pointer; transition:border-color 0.2s; }
  .main-card-wrap.active { border-color:#00e676; box-shadow:0 0 12px #00e67655; }
  .card-label { text-align:center; font-size:11px; font-weight:800; color:#00e676; margin-bottom:4px; }
  .main-card-head { display:grid; grid-template-columns:repeat(5,1fr); gap:3px; margin-bottom:3px; flex-shrink:0; }
  .main-card-head span { text-align:center; font-size:12px; font-weight:800; padding:4px 0; border-radius:4px; color:#fff; }
  .main-card-grid { display:grid; grid-template-columns:repeat(5,1fr); grid-template-rows:repeat(5,auto); gap:3px; }
  .main-card-cell { display:flex; align-items:center; justify-content:center; background:#252247; border-radius:5px; font-size:12px; font-weight:700; color:#ddd; border:1px solid #2a2748; padding:8px 0; min-height:30px; }
  .main-card-cell.marked { background:#43a047; color:#fff; box-shadow:0 0 6px #43a047; }
  .main-card-cell.free { background:#43a047; color:#fff; }
  .main-card-cell.win { animation:winPulse 0.5s infinite alternate; }
  @keyframes winPulse { from{box-shadow:0 0 6px #00e676;} to{box-shadow:0 0 16px #00e676;} }
  .bingo-red-btn { margin-top:8px; padding:11px; border:none; border-radius:8px; background:#e53935; color:#fff; font-weight:900; font-size:14px; letter-spacing:1.5px; cursor:pointer; width:100%; }
  .bingo-red-btn:disabled { background:#444; color:#888; }
  .game-bottom { display:flex; align-items:center; justify-content:space-between; padding:8px; background:#15132a; border-top:1px solid #2a2748; flex-shrink:0; }
  .leave-btn { background:#00c853; color:#000; border:none; border-radius:6px; padding:10px 22px; font-weight:900; font-size:13px; cursor:pointer; }
  .powered { text-align:center; font-size:9px; color:#666; margin-top:4px; }
  .wallet-overlay { position:fixed; inset:0; background:rgba(0,0,0,0.78); display:none; align-items:flex-end; justify-content:center; z-index:1500; }
  .wallet-overlay.show { display:flex; }
  .wallet-sheet { width:100%; max-width:480px; background:#16131f; border-top-left-radius:20px; border-top-right-radius:20px; padding:14px 14px 20px; box-shadow:0 -10px 40px rgba(0,0,0,0.8); animation:sheetUp 0.28s ease; max-height:94vh; overflow-y:auto; }
  @keyframes sheetUp { from { transform:translateY(100%); } to { transform:translateY(0); } }
  .ws-header { display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:12px; }
  .ws-user .name { font-size:19px; font-weight:800; color:#fff; }
  .ws-user .phone { font-size:12.5px; color:#9a94b8; margin-top:1px; }
  .ws-wallet-row { font-size:13px; margin-top:6px; color:#9a94b8; display:flex; gap:14px; align-items:center; }
  .ws-wallet-row b { color:#2ecc71; font-size:16px; }
  .ws-wallet-row .birr { color:#cfc9e6; font-size:12px; }
  .ws-header-right { display:flex; gap:8px; align-items:center; }
  .ws-refresh { background:#1e1b30; border:1px solid #38325c; color:#fff; border-radius:22px; padding:8px 14px; font-size:12px; font-weight:700; display:flex; align-items:center; gap:5px; cursor:pointer; }
  .ws-close { width:36px; height:36px; border-radius:50%; background:#1e1b30; border:1px solid #38325c; color:#fff; font-size:15px; cursor:pointer; display:flex; align-items:center; justify-content:center; }
  .ws-tabs { display:flex; gap:6px; margin:4px 0 14px; border-bottom:1px solid #262240; padding-bottom:10px; }
  .ws-tab { padding:7px 14px; border-radius:16px; font-size:13px; font-weight:700; color:#b9b3d6; background:transparent; border:none; cursor:pointer; }
  .ws-tab.active { background:#27ae60; color:#fff; box-shadow:0 3px 12px #27ae6055; }
  .ws-method-row { display:flex; justify-content:space-between; align-items:center; background:#221e38; border-radius:14px; padding:10px 12px; margin-bottom:12px; border:1px solid #34305a; }
  .ws-method-select-wrap { background:#141126; border:1.5px solid #4a4478; border-radius:12px; padding:8px 12px; display:flex; align-items:center; gap:10px; }
  .ws-method-select-wrap select { background:transparent; color:#fff; border:none; outline:none; font-size:15px; font-weight:700; appearance:none; padding-right:16px; cursor:pointer; }
  .ws-method-select-wrap option { background:#1a1730; color:#fff; }
  .ws-method-arrow { color:#fff; font-size:12px; }
  .ws-receiver { text-align:right; }
  .ws-receiver-flex { display:flex; align-items:center; gap:8px; }
  .ws-receiver .num { font-size:15px; font-weight:800; color:#fff; }
  .ws-receiver .holder { font-size:11px; color:#9a94b8; margin-top:2px; }
  .ws-copy { background:transparent; border:1px solid #2ecc71; color:#2ecc71; border-radius:8px; padding:6px 10px; font-size:12px; font-weight:700; cursor:pointer; }
  .ws-instruction { background:#11232b; border:1px solid #1f4854; border-radius:14px; padding:14px; margin-bottom:10px; font-size:13px; line-height:1.65; color:#e6eef2; }
  .ws-instruction p { margin-bottom:10px; }
  .ws-instruction .am { color:#fff; }
  .ws-instruction .fingers { font-size:17px; letter-spacing:2px; }
  .ws-sms-wrap { border:1.5px solid #4a4478; border-radius:14px; overflow:hidden; margin-bottom:14px; background:#1b1830; }
  .ws-textarea { width:100%; min-height:110px; resize:none; background:transparent; border:none; padding:12px; color:#fff; font-size:13px; outline:none; font-family:inherit; }
  .ws-textarea::placeholder { color:#7a7499; }
  .ws-paste-bar { background:#252247; text-align:center; padding:11px; color:#7fb8ff; font-size:13px; font-weight:700; cursor:pointer; border-top:1px solid #34305a; }
  .ws-paste-bar:active { background:#2d2a52; }
  .ws-howto { display:inline-flex; align-items:center; gap:8px; background:#e53935; color:#fff; border:none; border-radius:12px; padding:12px 16px; font-size:13px; font-weight:800; cursor:pointer; margin-bottom:12px; box-shadow:0 4px 14px #e5393555; }
  .ws-howto .play { width:22px; height:22px; border-radius:50%; background:#fff; color:#e53935; display:flex; align-items:center; justify-content:center; font-size:11px; }
  .ws-bottom-btns { display:flex; gap:10px; align-items:center; }
  .ws-clear { background:#1e1b30; border:1px solid #38325c; color:#fff; border-radius:12px; padding:14px 18px; font-size:14px; font-weight:700; cursor:pointer; }
  .ws-verify { flex:1; background:#27ae60; color:#fff; border:none; border-radius:12px; padding:15px; font-size:15px; font-weight:800; cursor:pointer; box-shadow:0 4px 18px #27ae6066; }
  .ws-verify:active { transform:scale(0.98); }
  .ws-panel { display:none; }
  .ws-panel.active { display:block; }
  .ws-field-label { font-size:12px; color:#9a94b8; margin:8px 0 6px; }
  .ws-field { width:100%; background:#1b1830; border:1.5px solid #4a4478; border-radius:12px; padding:14px; color:#fff; font-size:15px; font-weight:700; outline:none; margin-bottom:12px; }
  .ws-history-item { display:flex; justify-content:space-between; align-items:center; padding:12px 10px; border-bottom:1px solid #262240; font-size:12px; }
  .ws-history-item .plus { color:#2ecc71; font-weight:800; }
  .ws-history-item .minus { color:#ff5252; font-weight:800; }
  .ws-invite-box { background:#11232b; border:1px solid #1f4854; border-radius:14px; padding:16px; text-align:center; margin-bottom:12px; }
  .ws-invite-link { background:#1b1830; border:1px solid #4a4478; border-radius:10px; padding:10px; font-size:12px; color:#7fb8ff; word-break:break-all; margin:10px 0; }
  .win-overlay { position:fixed; inset:0; background:rgba(0,0,0,0.9); display:none; align-items:center; justify-content:center; z-index:1000; padding:16px; }
  .win-overlay.show { display:flex; }
  .win-card { background:#fff; color:#000; border-radius:16px; padding:18px; max-width:380px; width:100%; text-align:center; animation:pop 0.4s ease; }
  @keyframes pop { from{transform:scale(0.7);opacity:0;} to{transform:scale(1);opacity:1;} }
  .win-card h2 { font-size:17px; color:#1565c0; font-weight:700; }
  .win-card p { font-size:12px; color:#333; margin:4px 0 12px; }
  .win-prize { background:#e8f5e9; border-radius:10px; padding:10px; margin-bottom:12px; font-size:13px; color:#2e7d32; font-weight:800; }
  .win-grid { display:grid; grid-template-columns:repeat(5,1fr); gap:0; border:2px solid #1a1a1a; border-radius:8px; overflow:hidden; margin-bottom:10px; }
  .win-grid .wg-head { font-weight:800; color:#fff; padding:8px 0; font-size:14px; border-right:1px solid #1a1a1a; }
  .win-grid .wg-head:last-child { border-right:none; }
  .win-grid .wg-cell { padding:14px 0; background:#f5f5f5; font-weight:700; font-size:15px; color:#222; border-right:1px solid #ddd; border-top:1px solid #ddd; }
  .win-grid .wg-cell:last-child { border-right:none; }
  .wg-cell.win-line { background:#43a047; color:#fff; }
  .wg-cell.last-call { background:#90caf9; color:#222; }
  .wg-cell.called { background:#e53935; color:#fff; }
  .wg-cell.free { background:#fff; font-size:12px; color:#333; }
  .win-legend { display:grid; grid-template-columns:1fr 1fr; gap:6px; font-size:10px; text-align:left; margin-bottom:12px; padding:0 4px; }
  .legend-item { display:flex; align-items:center; gap:5px; color:#333; }
  .legend-box { width:14px; height:14px; border-radius:3px; border:1px solid #ccc; }
  .progress-row { display:flex; align-items:center; gap:10px; margin-bottom:12px; }
  .progress-bar { flex:1; height:10px; background:#e0e0e0; border-radius:5px; overflow:hidden; }
  .progress-fill { height:100%; width:40%; background:linear-gradient(90deg,#ff9800,#4caf50); border-radius:5px; transition:width 0.5s ease; }
  .progress-num { font-weight:900; font-size:18px; color:#1a1a1a; min-width:24px; }
  .win-card .btn-close { width:100%; padding:12px; border:none; border-radius:10px; background:#1565c0; color:#fff; font-weight:800; font-size:14px; cursor:pointer; }
  .toast { position:fixed; bottom:80px; left:50%; transform:translateX(-50%); background:#333; color:#fff; padding:10px 20px; border-radius:20px; font-size:12px; opacity:0; transition:0.3s; pointer-events:none; z-index:2000; }
  .toast.show { opacity:1; }
</style>
</head>
<body>

<div class="screen active" id="screenLobby">
  <div class="topbar">
    <div class="icons">✕</div>
    <div class="title">ALFA BINGO</div>
    <div class="icons">⌄ ⋮</div>
  </div>
  <div class="wallet-row">
    <div class="item" onclick="openWalletSheet()">
      <div class="label">Wallet</div>
      <div class="value green" id="walletVal">0.00</div>
    </div>
    <div class="item"><div class="label">Connection</div><div class="value blue">● Online</div></div>
    <div class="item"><div class="label">Stake</div><div class="value gold" id="stakeVal">10.00</div></div>
  </div>
  <div class="info-row">
    <div class="pill warn" id="timer">⏱ 00:45</div>
    <div class="pill">🃏 Cards: <b id="cardsCount">2</b></div>
    <div class="pill win">💰 Derash: <b id="derashVal">1544.00</b></div>
    <div class="pill prize">🎯 Any 1 line</div>
  </div>
  <div class="number-grid" id="numberGrid"></div>
  <div class="preview-area" id="previewArea"></div>
  <div class="lobby-actions">
    <button class="btn-deposit" onclick="openWalletSheet()">💰 Wallet / Deposit</button>
    <button class="btn-prize" onclick="showToast('🏆 Prize ገፅ')">🏆 Prize</button>
  </div>
</div>

<div class="screen" id="screenGame">
  <div class="topbar">
    <div class="icons">✕</div>
    <div class="title">ALFA BINGO</div>
    <div class="icons">⌄ ⋮</div>
  </div>
  <div class="game-top">
    <div class="box">Cards<b id="gCards">2</b></div>
    <div class="box">Derash<b id="gDerash">1544.00</b></div>
    <div class="box">Addis<b>⌄</b></div>
    <div class="muted" onclick="toggleMute()">🔇 Muted<span class="badge" id="mutedBadge">9</span></div>
  </div>
  <div class="game-layout">
    <div class="columns-area">
      <div class="col-head">
        <span class="hB">B</span><span class="hI">I</span><span class="hN">N</span>
        <span class="hG">G</span><span class="hO">O</span>
      </div>
      <div class="cols-grid" id="colsGrid"></div>
    </div>
    <div class="active-card-area">
      <div class="recent-calls" id="recentCalls"></div>
      <div class="latest-call-area">
        <div class="ring-wrap">
          <svg class="ring-svg" viewBox="0 0 60 60">
            <circle class="ring-bg" cx="30" cy="30" r="25"></circle>
            <circle class="ring-fg" id="ringFg" cx="30" cy="30" r="25"></circle>
          </svg>
          <div class="latest-number" id="latestNumber">—</div>
        </div>
        <div class="latest-label">LATEST</div>
      </div>
      <div class="switches">
        <label><input type="checkbox" id="markSwitch" checked onchange="toggleAutoMark()"> Mark</label>
        <label><input type="checkbox" id="bingoSwitch" onchange="toggleBingoMode()"> Bingo</label>
      </div>
      <div class="cards-column" id="cardsColumn"></div>
      <button class="bingo-red-btn" id="bingoBtn" onclick="declareBingo()" disabled>BINGO</button>
    </div>
  </div>
  <div class="game-bottom">
    <button class="leave-btn" onclick="leaveGame()">LEAVE</button>
    <div style="font-size:10px;color:#888;">12.17.2026</div>
  </div>
  <div class="powered">POWERED BY Maraki Tech</div>
</div>

<div class="wallet-overlay" id="walletOverlay">
  <div class="wallet-sheet">
    <div class="ws-header">
      <div class="ws-user">
        <div class="name" id="wsName">Dani@</div>
        <div class="phone" id="wsPhone">0996775367</div>
        <div class="ws-wallet-row">
          <span>Wallet</span>
          <b id="wsWallet">0.00</b>
          <span class="birr">Birr</span>
        </div>
      </div>
      <div class="ws-header-right">
        <button class="ws-refresh" onclick="refreshWallet()">↻ Refresh</button>
        <button class="ws-close" onclick="closeWalletSheet()">✕</button>
      </div>
    </div>
    <div class="ws-tabs">
      <button class="ws-tab active" onclick="switchWalletTab('deposit', this)">Deposit</button>
      <button class="ws-tab" onclick="switchWalletTab('withdraw', this)">Withdraw</button>
      <button class="ws-tab" onclick="switchWalletTab('invite', this)">Invite</button>
      <button class="ws-tab" onclick="switchWalletTab('history', this)">History</button>
    </div>
    <div class="ws-panel active" id="ws-deposit">
      <div class="ws-method-row">
        <div class="ws-method-select-wrap">
          <select class="ws-method-select"><option value="telebirr">Telebirr</option></select>
          <span class="ws-method-arrow">▼</span>
        </div>
        <div class="ws-receiver">
          <div class="ws-receiver-flex">
            <div>
              <div class="num" id="receiverNum">0996775367</div>
              <div class="holder" id="receiverName">Daniel Yimer</div>
            </div>
            <button class="ws-copy" onclick="copyReceiver()">Copy</button>
          </div>
        </div>
      </div>
      <div class="ws-instruction">
        <p>🇬🇧 Pay first, then enter the SMS message content in the box and send.</p>
        <p class="am">🇪🇹 ከላይ ባለው አካውንት ክፍያ ከፈጸሙ በኋላ ወደ ስልክዎ የሚገባውን ሙሉ የ SMS መልእክት በሚቀጥለው መላኪያ ሳጥን ውስጥ አስገብተው ይላኩ።</p>
        <div class="fingers">👇👇👇👇👇👇👇👇👇</div>
      </div>
      <div class="ws-sms-wrap">
        <textarea class="ws-textarea" id="smsInput" placeholder="Paste payment SMS or transaction code"></textarea>
        <div class="ws-paste-bar" onclick="pasteClipboard()">Click me to paste copied</div>
      </div>
      <button class="ws-howto" onclick="showToast('🎬 How to Deposit ቪዲዮ')"><span class="play">▶</span> How to Deposit?</button>
      <div class="ws-bottom-btns">
        <button class="ws-clear" onclick="clearSms()">Clear</button>
        <button class="ws-verify" onclick="verifyDeposit()">Verify & deposit</button>
      </div>
    </div>
    <div class="ws-panel" id="ws-withdraw">
      <div class="ws-field-label">የሚያወጡት መጠን (Birr)</div>
      <input type="number" class="ws-field" id="withdrawInput" placeholder="ለምሳሌ 100">
      <div class="ws-field-label">የቴሌብር ቁጥር</div>
      <input type="text" class="ws-field" id="withdrawAccount" placeholder="09XXXXXXXX">
      <button class="ws-verify" onclick="verifyWithdraw()">Verify & withdraw</button>
    </div>
    <div class="ws-panel" id="ws-invite">
      <div class="ws-invite-box">
        <div style="font-size:15px;font-weight:800;color:#ffd700;">🎁 ጓደኛዎን ይጋብዙ</div>
        <p style="font-size:12px;color:#9a94b8;margin:6px 0;">ሁለታችሁም 10 Birr ያግኙ!</p>
        <div class="ws-invite-link" id="inviteLink">https://t.me/AlfaBingo_Zone_bot?start=ref_0996775367</div>
        <button class="ws-verify" onclick="copyInvite()">🔗 ሊንኩን ቅዳ</button>
      </div>
    </div>
    <div class="ws-panel" id="ws-history"><div id="wsHistoryList"></div></div>
  </div>
</div>

<div class="win-overlay" id="winOverlay">
  <div class="win-card">
    <h2 id="winTitle">🎉 BINGO! 🎉</h2>
    <p id="winSub">እንኳን ደስ አለዎት!</p>
    <div class="win-prize" id="winPrize">💰 ሽልማት: 0.00 Birr</div>
    <div class="win-grid" id="winGrid"></div>
    <div class="win-legend">
      <div class="legend-item"><div class="legend-box" style="background:#43a047"></div>WINNING LINE</div>
      <div class="legend-item"><div class="legend-box" style="background:#90caf9"></div>LAST CALL</div>
      <div class="legend-item"><div class="legend-box" style="background:#e53935"></div>CALLED NUMBER</div>
      <div class="legend-item"><div class="legend-box" style="background:#fff;border:1px solid #ccc"></div>NOT CALLED</div>
    </div>
    <div class="progress-row">
      <div class="progress-bar"><div class="progress-fill" id="progressFill"></div></div>
      <div class="progress-num" id="progressNum">5</div>
    </div>
    <button class="btn-close" onclick="closeWin()">ተመልስ</button>
  </div>
</div>

<div class="toast" id="toast"></div>

<script>
const API_BASE = window.location.origin;
const socket = io(API_BASE, { transports: ['websocket', 'polling'] });

const CONFIG = {
  userName: 'Dani@',
  userPhone: '0996775367',
  receiverNumber: '0996775367',
  receiverName: 'Daniel Yimer',
  minDeposit: 10,
  minWithdrawal: 50,
  maxNumber: 100,
  drawInterval: 5500,
  gameStartCountdown: 45,
  stakeOptions: [10, 20, 50, 100]
};

let calledNumbers = [];
let latestNumber = null;
let playerCards = [];
let activeCardIndex = 0;
let gameOver = false;
let muted = false;
let autoMark = true;
let timeLeft = 45;
let ringInterval = null;
let ringTimeLeft = 5.5;

let SERVER_USER_ID = null;
let SERVER_CARDS = [];
let SERVER_CALLED = [];
let SERVER_STATUS = 'waiting';

let wallet = 0;
let currentStake = 10;
let transactions = [];
let derash = 1544.00;

function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  document.getElementById(id).classList.add('active');
}

function updateWalletUI() {
  document.getElementById('walletVal').textContent = wallet.toFixed(2);
  document.getElementById('stakeVal').textContent = currentStake.toFixed(2);
  document.getElementById('derashVal').textContent = derash.toFixed(2);
  const wsWallet = document.getElementById('wsWallet');
  if (wsWallet) wsWallet.textContent = wallet.toFixed(2);
  document.getElementById('gDerash').textContent = derash.toFixed(2);
}

function openWalletSheet() {
  document.getElementById('wsName').textContent = CONFIG.userName;
  document.getElementById('wsPhone').textContent = CONFIG.userPhone;
  document.getElementById('receiverNum').textContent = CONFIG.receiverNumber;
  document.getElementById('receiverName').textContent = CONFIG.receiverName;
  updateWalletUI();
  renderHistory();
  document.getElementById('walletOverlay').classList.add('show');
  if (SERVER_USER_ID) refreshWallet();
}
function closeWalletSheet() { document.getElementById('walletOverlay').classList.remove('show'); }
document.getElementById('walletOverlay').addEventListener('click', (e) => {
  if (e.target.id === 'walletOverlay') closeWalletSheet();
});
function switchWalletTab(tab, btn) {
  document.querySelectorAll('.ws-tab').forEach(t => t.classList.remove('active'));
  btn.classList.add('active');
  document.querySelectorAll('.ws-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('ws-' + tab).classList.add('active');
}

async function refreshWallet() {
  if (!SERVER_USER_ID) return;
  try {
    const res = await fetch(API_BASE + '/api/wallet/' + SERVER_USER_ID);
    const data = await res.json();
    if (data.ok) {
      wallet = data.wallet;
      currentStake = data.stake;
      transactions = data.transactions;
      updateWalletUI();
      renderHistory();
      showToast('🔄 ተዘምኗል');
    }
  } catch (e) { showToast('⚠️ ግንኙነት ተቋርጧል'); }
}

function renderHistory() {
  const list = document.getElementById('wsHistoryList');
  if (!list) return;
  list.innerHTML = '';
  if (!transactions || transactions.length === 0) {
    list.innerHTML = '<div style="text-align:center;padding:24px;color:#7a7499;font-size:12px;">ገና ግብይት አልተደረገም</div>';
    return;
  }
  transactions.forEach(tx => {
    const div = document.createElement('div');
    div.className = 'ws-history-item';
    const icon = tx.type === 'deposit' ? '⬇️' : tx.type === 'withdraw' ? '⬆️' : tx.type === 'win' ? '🏆' : '🎮';
    const cls = (tx.type === 'deposit' || tx.type === 'win') ? 'plus' : 'minus';
    const sign = (tx.type === 'deposit' || tx.type === 'win') ? '+' : '-';
    div.innerHTML = '<div><div>' + icon + ' ' + tx.description + '</div><div style="font-size:10px;color:#7a7499;">' + new Date(tx.created_at).toLocaleString() + '</div></div><div class="' + cls + '">' + sign + Number(tx.amount).toFixed(2) + '</div>';
    list.appendChild(div);
  });
}

function copyReceiver() {
  navigator.clipboard?.writeText(CONFIG.receiverNumber).then(() => showToast('✅ ቁጥሩ ተቀድቷል'));
}
async function pasteClipboard() {
  try {
    const text = await navigator.clipboard.readText();
    if (text) { document.getElementById('smsInput').value = text; showToast('✅ ተለጥፏል'); }
  } catch (e) { showToast('⚠️ ክሊፕቦርድ አልተፈቀደም'); }
}
function clearSms() { document.getElementById('smsInput').value = ''; }

async function verifyDeposit() {
  const sms = document.getElementById('smsInput').value.trim();
  if (!sms || sms.length < 5) { showToast('❌ SMS ያስገቡ'); return; }
  try {
    const res = await fetch(API_BASE + '/api/deposit', {
      method: 'POST', headers: {'Content-Type':'application/json'},
      body: JSON.stringify({ user_id: SERVER_USER_ID, sms })
    });
    const data = await res.json();
    if (data.ok) {
      wallet += data.amount;
      updateWalletUI();
      clearSms();
      closeWalletSheet();
      showToast('✅ ' + data.amount.toFixed(2) + ' Birr ተጨምሯል');
    } else showToast('❌ ' + (data.error || 'ማረጋገጫ አልተሳካም'));
  } catch (e) { showToast('⚠️ ግንኙነት ተቋርጧል'); }
}

async function verifyWithdraw() {
  const amount = parseFloat(document.getElementById('withdrawInput').value);
  const account = document.getElementById('withdrawAccount').value.trim();
  if (!amount || amount < CONFIG.minWithdrawal) { showToast('❌ ዝቅተኛ መጠን: ' + CONFIG.minWithdrawal); return; }
  if (!account || account.length < 9) { showToast('❌ የቴሌብር ቁጥር ያስገቡ'); return; }
  if (amount > wallet) { showToast('❌ በቂ ገንዘብ የለም'); return; }
  try {
    const res = await fetch(API_BASE + '/api/withdraw', {
      method: 'POST', headers: {'Content-Type':'application/json'},
      body: JSON.stringify({ user_id: SERVER_USER_ID, amount, account })
    });
    const data = await res.json();
    if (data.ok) {
      wallet -= amount;
      updateWalletUI();
      document.getElementById('withdrawInput').value = '';
      document.getElementById('withdrawAccount').value = '';
      closeWalletSheet();
      showToast('✅ ' + amount.toFixed(2) + ' Birr ተወጥቷል');
    } else showToast('❌ ' + (data.error || 'ማረጋገጫ አልተሳካም'));
  } catch (e) { showToast('⚠️ ግንኙነት ተቋርጧል'); }
}

function copyInvite() {
  const link = document.getElementById('inviteLink').textContent;
  navigator.clipboard?.writeText(link).then(() => showToast('✅ ሊንኩ ተቀድቷል'));
}

function buildNumberGrid() {
  const grid = document.getElementById('numberGrid');
  grid.innerHTML = '';
  for (let n = 1; n <= CONFIG.maxNumber; n++) {
    const cell = document.createElement('div');
    cell.className = 'num-cell';
    cell.textContent = n;
    cell.id = 'num-' + n;
    grid.appendChild(cell);
  }
}

function renderPreviewCards() {
  const area = document.getElementById('previewArea');
  if (!area) return;
  area.innerHTML = '';
  playerCards.forEach((card, idx) => {
    const wrap = document.createElement('div');
    wrap.className = 'mini-card' + (idx === activeCardIndex ? ' active' : '');
    wrap.onclick = () => { activeCardIndex = idx; renderPreviewCards(); renderAllCards(); goToGameScreen(); };
    const h4 = document.createElement('h4');
    h4.textContent = idx === 0 ? 'Card 117' : 'Card 2';
    wrap.appendChild(h4);
    const head = document.createElement('div');
    head.className = 'mini-head';
    ['B','I','N','G','O'].forEach(h => {
      const s = document.createElement('span');
      s.textContent = h; s.className = 'h' + h;
      head.appendChild(s);
    });
    wrap.appendChild(head);
    const grid = document.createElement('div');
    grid.className = 'mini-grid';
    card.numbers.forEach((num, i) => {
      const d = document.createElement('div');
      d.textContent = num === 'FREE' ? '*' : num;
      if (num === 'FREE') d.classList.add('free');
      if (card.marked.has(i)) d.classList.add('marked');
      grid.appendChild(d);
    });
    wrap.appendChild(grid);
    area.appendChild(wrap);
  });
}

function renderColumns() {
  const grid = document.getElementById('colsGrid');
  if (!grid) return;
  grid.innerHTML = '';
  const ranges = [[1,15],[16,30],[31,45],[46,60],[61,75]];
  for (let row = 0; row < 15; row++) {
    for (let col = 0; col < 5; col++) {
      const num = ranges[col][0] + row;
      const cell = document.createElement('div');
      cell.className = 'col-cell';
      cell.textContent = num;
      if (SERVER_CALLED.includes(num)) cell.classList.add('called');
      if (num === latestNumber) cell.classList.add('latest');
      grid.appendChild(cell);
    }
  }
}

function renderAllCards() {
  const col = document.getElementById('cardsColumn');
  if (!col) return;
  col.innerHTML = '';
  playerCards.forEach((card, idx) => {
    const wrap = document.createElement('div');
    wrap.className = 'main-card-wrap' + (idx === activeCardIndex ? ' active' : '');
    wrap.onclick = (e) => {
      if (e.target.classList.contains('main-card-cell')) return;
      activeCardIndex = idx;
      renderAllCards();
      renderPreviewCards();
    };
    const label = document.createElement('div');
    label.className = 'card-label';
    label.textContent = idx === 0 ? 'Card #117' : 'Card #2';
    wrap.appendChild(label);
    const head = document.createElement('div');
    head.className = 'main-card-head';
    ['B','I','N','G','O'].forEach(h => {
      const s = document.createElement('span');
      s.textContent = h; s.className = 'h' + h;
      head.appendChild(s);
    });
    wrap.appendChild(head);
    const grid = document.createElement('div');
    grid.className = 'main-card-grid';
    card.numbers.forEach((num, i) => {
      const cell = document.createElement('div');
      cell.className = 'main-card-cell';
      cell.textContent = num === 'FREE' ? '*' : num;
      if (num === 'FREE') cell.classList.add('free');
      if (card.marked.has(i)) cell.classList.add('marked');
      if (num !== 'FREE') {
        cell.onclick = (e) => {
          e.stopPropagation();
          activeCardIndex = idx;
          toggleMark(idx, i);
        };
      }
      grid.appendChild(cell);
    });
    wrap.appendChild(grid);
    col.appendChild(wrap);
  });
  updateBingoBtn();
}

function toggleMark(cardIdx, i) {
  if (gameOver) return;
  const card = playerCards[cardIdx];
  const num = card.numbers[i];
  if (!SERVER_CALLED.includes(num)) { showToast('ቁጥሩ ገና አልተጠራም!'); return; }
  if (card.marked.has(i)) card.marked.delete(i);
  else card.marked.add(i);
  renderAllCards();
  renderPreviewCards();
}

function updateBingoBtn() {
  const card = playerCards[activeCardIndex];
  document.getElementById('bingoBtn').disabled = !card || card.marked.size < 5;
}

function renderRecentCalls() {
  const box = document.getElementById('recentCalls');
  if (!box) return;
  box.innerHTML = '';
  const recent = SERVER_CALLED.slice(-6).reverse();
  recent.forEach((num, i) => {
    const s = document.createElement('span');
    s.textContent = num;
    if (i === 0) s.classList.add('latest');
    else if (i % 3 === 0) s.classList.add('green');
    else if (i % 3 === 1) s.classList.add('gold');
    else s.classList.add('purple');
    box.appendChild(s);
  });
}

function updateLatestNumber(num) {
  const el = document.getElementById('latestNumber');
  if (el) el.textContent = num;
}

function startRingTimer() {
  const ring = document.getElementById('ringFg');
  if (!ring) return;
  const circumference = 2 * Math.PI * 25;
  ring.style.strokeDasharray = circumference;
  if (ringInterval) clearInterval(ringInterval);
  ringTimeLeft = CONFIG.drawInterval / 1000;
  ring.style.strokeDashoffset = 0;
  ringInterval = setInterval(() => {
    if (gameOver) { clearInterval(ringInterval); return; }
    ringTimeLeft -= 0.1;
    if (ringTimeLeft <= 0) ringTimeLeft = CONFIG.drawInterval / 1000;
    const offset = circumference * (1 - ringTimeLeft / (CONFIG.drawInterval / 1000));
    ring.style.strokeDashoffset = offset;
  }, 100);
}

function speakNumber(num) {
  if (!('speechSynthesis' in window)) return;
  const utter = new SpeechSynthesisUtterance(String(num));
  utter.lang = 'en-US'; utter.rate = 1.1;
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(utter);
}

function goToGameScreen() {
  if (wallet < currentStake) {
    showToast('❌ በቂ ገንዘብ የለም! Deposit ያድርጉ');
    openWalletSheet();
    return;
  }
  socket.emit('join_game', { user_id: SERVER_USER_ID, name: CONFIG.userName });
  showScreen('screenGame');
  renderColumns();
  renderAllCards();
  renderRecentCalls();
}

function declareBingo() {
  if (gameOver) return;
  socket.emit('claim_bingo', { user_id: SERVER_USER_ID, card_index: activeCardIndex });
}

function showWinModal(winLine, prize) {
  const card = playerCards[activeCardIndex];
  const grid = document.getElementById('winGrid');
  grid.innerHTML = '';
  const heads = ['B','I','N','G','O'];
  const colors = ['#d32f2f','#f9a825','#388e3c','#1976d2','#7b1fa2'];
  heads.forEach((h, i) => {
    const d = document.createElement('div');
    d.className = 'wg-head'; d.style.background = colors[i]; d.textContent = h;
    grid.appendChild(d);
  });
  card.numbers.forEach((num, i) => {
    const d = document.createElement('div');
    d.className = 'wg-cell'; d.textContent = num;
    if (winLine.includes(i)) d.classList.add('win-line');
    else if (num === latestNumber) d.classList.add('last-call');
    else if (SERVER_CALLED.includes(num)) d.classList.add('called');
    else if (num === 'FREE') d.classList.add('free');
    grid.appendChild(d);
  });
  document.getElementById('winTitle').textContent = '🎉 BINGO! 🎉';
  document.getElementById('winSub').textContent = 'እንኳን ደስ አለዎት!';
  document.getElementById('winPrize').textContent = '💰 ሽልማት: ' + prize.toFixed(2) + ' Birr';
  const progress = Math.min(100, Math.round((SERVER_CALLED.length / CONFIG.maxNumber) * 100));
  document.getElementById('progressFill').style.width = progress + '%';
  document.getElementById('progressNum').textContent = SERVER_CALLED.length;
  document.getElementById('winOverlay').classList.add('show');
}

function closeWin() { document.getElementById('winOverlay').classList.remove('show'); }

function toggleAutoMark() { autoMark = document.getElementById('markSwitch').checked; }
function toggleBingoMode() { const on = document.getElementById('bingoSwitch').checked; if (on) showToast('🎯 BINGO ሁነታ ተከፍቷል'); }
function toggleMute() { muted = !muted; showToast(muted ? '🔇 ድምጽ ጠፍቷል' : '🔊 ድምጽ ተመልሷል'); }

function leaveGame() {
  if (ringInterval) clearInterval(ringInterval);
  gameOver = false;
  showScreen('screenLobby');
}

function showToast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 1800);
}

async function init() {
  if (window.Telegram && window.Telegram.WebApp) {
    const tg = window.Telegram.WebApp;
    tg.ready(); tg.expand();
    try {
      const res = await fetch(API_BASE + '/api/auth', {
        method: 'POST', headers: {'Content-Type':'application/json'},
        body: JSON.stringify({ initData: tg.initData || '' })
      });
      const data = await res.json();
      if (data.ok) {
        SERVER_USER_ID = data.user.user_id;
        wallet = data.user.wallet;
        currentStake = data.user.stake;
        CONFIG.userName = (data.user.first_name || 'Player') + '@';
        CONFIG.userPhone = data.user.username ? '@' + data.user.username : '0996775367';
      }
    } catch (e) {
      SERVER_USER_ID = 'test_user_1';
      wallet = 100;
    }
  } else {
    SERVER_USER_ID = 'test_user_1';
    wallet = 100;
  }

  updateWalletUI();
  buildNumberGrid();
  renderColumns();
  renderRecentCalls();
  renderHistory();
  showScreen('screenLobby');
}

socket.on('connect', () => console.log('✅ Connected'));
socket.on('state', (data) => {
  SERVER_STATUS = data.status;
  SERVER_CALLED = data.called || [];
  latestNumber = data.latest;
  renderColumns();
  renderRecentCalls();
});
socket.on('your_cards', (data) => {
  SERVER_CARDS = data.cards || [];
  playerCards = SERVER_CARDS.map(c => ({ numbers: c.numbers, marked: new Set(c.marked) }));
  activeCardIndex = 0;
  renderAllCards();
  renderPreviewCards();
});
socket.on('number_called', (data) => {
  latestNumber = data.number;
  SERVER_CALLED = data.called;
  if (autoMark) {
    playerCards.forEach(card => {
      const idx = card.numbers.indexOf(data.number);
      if (idx !== -1 && !card.marked.has(idx)) card.marked.add(idx);
    });
  }
  renderColumns();
  renderRecentCalls();
  renderAllCards();
  renderPreviewCards();
  updateLatestNumber(data.number);
  startRingTimer();
  if (!muted) speakNumber(data.number);
});
socket.on('bingo_winner', (data) => {
  gameOver = true;
  if (ringInterval) clearInterval(ringInterval);
  showToast('🏆 ' + data.name + ' አሸነፈ! ሽልማት: ' + data.prize + ' Birr');
  if (data.user_id === SERVER_USER_ID) showWinModal(data.win_line, data.prize);
});
socket.on('bingo_rejected', () => showToast('❌ BINGO አልተረጋገጠም'));
socket.on('countdown', (data) => {
  const el = document.getElementById('timer');
  if (el) el.textContent = '⏱ 00:' + String(data.left).padStart(2, '0');
});
socket.on('new_round', (data) => {
  gameOver = false;
  showToast('🔄 አዲስ ዙር! ቆጠራ: ' + data.countdown + ' ሰከንድ');
});
socket.on('game_started', () => showToast('🎯 ጨዋታ ተጀመረ!'));
socket.on('game_ended', () => showToast('⏹ ጨዋታ አለቀ'));

init();
</script>
</body>
</html>`;

app.get('/', (req, res) => res.type('html').send(INDEX_HTML));

// ==================== 📡 REST API ====================
app.post('/api/auth', (req, res) => {
  const { initData } = req.body;
  const user = verifyTelegramInitData(initData);
  if (!user) return res.status(401).json({ ok: false, error: 'invalid_init_data' });
  ensureUser(String(user.id), user.username || '', user.first_name || '');
  const dbUser = getUser(String(user.id));
  res.json({ ok: true, user: dbUser });
});

app.get('/api/wallet/:userId', (req, res) => {
  const u = getUser(req.params.userId);
  if (!u) return res.status(404).json({ ok: false, error: 'no_user' });
  res.json({ ok: true, wallet: u.wallet, stake: u.stake, transactions: getTransactions(req.params.userId) });
});

app.post('/api/stake', (req, res) => {
  const { user_id, stake } = req.body;
  if (!CONFIG.STAKE_OPTIONS.includes(stake)) return res.status(400).json({ ok: false, error: 'invalid_stake' });
  db.prepare('UPDATE users SET stake=? WHERE user_id=?').run(stake, user_id);
  res.json({ ok: true, stake });
});

app.post('/api/deposit', (req, res) => {
  const { user_id, sms } = req.body;
  if (!sms || sms.trim().length < 5) return res.status(400).json({ ok: false, error: 'sms_required' });
  const match = sms.match(/(\d+(?:\.\d+)?)\s*(?:birr|etb|ብር)/i) || sms.match(/(\d{2,6})/);
  const amount = match ? parseFloat(match[1]) : 0;
  if (!amount || amount < CONFIG.MIN_DEPOSIT) return res.status(400).json({ ok: false, error: 'amount_not_found' });
  updateWallet(user_id, amount);
  addTransaction(user_id, 'deposit', amount, 'Deposit (Telebirr)');
  db.prepare('INSERT INTO deposits (user_id, sms, amount, status, created_at) VALUES (?,?,?,?,?)').run(user_id, sms, amount, 'approved', Date.now());
  res.json({ ok: true, amount });
});

app.post('/api/withdraw', (req, res) => {
  const { user_id, amount, account } = req.body;
  if (!amount || amount < CONFIG.MIN_WITHDRAWAL) return res.status(400).json({ ok: false, error: 'min_withdrawal' });
  if (!account || account.trim().length < 9) return res.status(400).json({ ok: false, error: 'invalid_account' });
  const u = getUser(user_id);
  if (!u || amount > u.wallet) return res.status(400).json({ ok: false, error: 'insufficient' });
  updateWallet(user_id, -amount);
  addTransaction(user_id, 'withdraw', amount, 'Withdrawal (' + account + ')');
  res.json({ ok: true, amount });
});

app.post('/api/admin/start_round', (req, res) => { startNewRound(); res.json({ ok: true }); });

// ==================== 🔌 SOCKET.IO ====================
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*', methods: ['GET', 'POST'] } });

io.on('connection', (socket) => {
  socket.emit('state', {
    status: gameState.status, called: gameState.called, latest: gameState.latest,
    countdown: gameState.countdown, roundId: gameState.roundId
  });

  socket.on('join_game', (data) => {
    const { user_id, name } = data;
    if (!user_id) return;
    if (!gameState.players[user_id]) {
      gameState.players[user_id] = { name: name || 'Player', cards: createCards() };
    }
    socket.join('game');
    socket.emit('your_cards', { cards: gameState.players[user_id].cards });
    io.to('game').emit('player_joined', { user_id, name });
  });

  socket.on('claim_bingo', (data) => {
    const { user_id, card_index } = data;
    const player = gameState.players[user_id];
    if (!player) return;
    const card = player.cards[card_index];
    if (!card) return;
    const marked = new Set(card.marked);
    card.numbers.forEach((n, i) => { if (n !== 'FREE' && gameState.called.includes(n)) marked.add(i); });
    const lines = [
      [0,1,2,3,4],[5,6,7,8,9],[10,11,12,13,14],[15,16,17,18,19],[20,21,22,23,24],
      [0,5,10,15,20],[1,6,11,16,21],[2,7,12,17,22],[3,8,13,18,23],[4,9,14,19,24],
      [0,6,12,18,24],[4,8,12,16,20]
    ];
    let winLine = null;
    for (const line of lines) { if (line.every(i => marked.has(i))) { winLine = line; break; } }
    if (!winLine) { socket.emit('bingo_rejected', { reason: 'no_line' }); return; }
    gameState.status = 'ended';
    const u = getUser(user_id);
    const prize = u.stake * CONFIG.PRIZE_MULTIPLIER;
    updateWallet(user_id, prize);
    addTransaction(user_id, 'win', prize, 'BINGO ሽልማት');
    gameState.winner = { user_id, name: player.name, card_index, win_line: winLine, prize };
    io.emit('bingo_winner', gameState.winner);
  });
});

// ==================== 🔄 GAME LOOP ====================
function startNewRound() {
  gameState.status = 'countdown';
  gameState.countdown = CONFIG.ROUND_COUNTDOWN;
  gameState.called = [];
  gameState.latest = null;
  gameState.winner = null;
  gameState.players = {};
  io.emit('new_round', { countdown: CONFIG.ROUND_COUNTDOWN });
}

let countdownTimer = null;
let drawTimer = null;

function startCountdown() {
  if (countdownTimer) clearInterval(countdownTimer);
  countdownTimer = setInterval(() => {
    if (gameState.status === 'countdown') {
      gameState.countdown--;
      io.emit('countdown', { left: gameState.countdown });
      if (gameState.countdown <= 0) {
        clearInterval(countdownTimer);
        gameState.status = 'playing';
        gameState.roundId++;
        io.emit('game_started', { roundId: gameState.roundId });
        startDrawing();
      }
    }
  }, 1000);
}

function startDrawing() {
  if (drawTimer) clearInterval(drawTimer);
  drawTimer = setInterval(() => {
    if (gameState.status !== 'playing') return;
    if (gameState.called.length >= CONFIG.MAX_NUMBER) {
      gameState.status = 'ended';
      io.emit('game_ended', { reason: 'all_called' });
      return;
    }
    let num;
    do { num = Math.floor(Math.random() * CONFIG.MAX_NUMBER) + 1; } while (gameState.called.includes(num));
    gameState.called.push(num);
    gameState.latest = num;
    io.emit('number_called', { number: num, called: gameState.called, latest: num });
  }, CONFIG.DRAW_INTERVAL);
}

// ==================== 🚀 START ====================
server.listen(CONFIG.PORT, '0.0.0.0', () => {
  console.log('🚀 ALFA BINGO server running on port ' + CONFIG.PORT);
  console.log('📡 WebSocket ready');
});

// በየ 90 ሰከንድ አዲስ ዙር
setInterval(() => {
  if (gameState.status === 'waiting' || gameState.status === 'ended') {
    startNewRound();
    startCountdown();
  }
}, 90000);
