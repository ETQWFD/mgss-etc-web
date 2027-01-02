#!/usr/bin/env node
'use strict';

/**
 * 猛鬼宿舍 ETC 真实局域网联机内核（内嵌 Node.js 运行）
 * - 仅使用 Node 内置模块（http / net / dgram / os），无任何 npm 依赖
 * - 房主即服务端：TCP 大厅 + 状态快照（20Hz） + UDP 局域网房间发现
 * - 最多 6 名真人（房主占 1 名），其余槽位由游戏内 AI 补位；猎梦者固定为 AI
 * - 本文件同时供 PC Electron 主进程和 Android libnode 加载
 *
 * 端口：控制 HTTP 127.0.0.1:45911；对局 TCP 0.0.0.0:45912；发现 UDP 0.0.0.0:45913
 * 可用命令行参数 --ctrl / --game / --disc 覆盖（测试/多实例用）。
 */

const http = require('http');
const net = require('net');
const dgram = require('dgram');
const os = require('os');

const MAX_MEMBERS = 6;
const PROTOCOL_VERSION = 1;

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--ctrl' && argv[i + 1]) out.ctrlPort = Number(argv[++i]);
    else if (a === '--game' && argv[i + 1]) out.gamePort = Number(argv[++i]);
    else if (a === '--disc' && argv[i + 1]) out.discPort = Number(argv[++i]);
  }
  return out;
}

function safeJsonParse(s, fallback) {
  try { return JSON.parse(s); } catch (e) { return fallback; }
}

function nowMs() { return Date.now(); }

function localIPv4List() {
  const cand = [];
  try {
    const ifs = os.networkInterfaces();
    for (const name of Object.keys(ifs)) {
      for (const it of ifs[name] || []) {
        if (it && (it.family === 'IPv4' || it.family === 4) && !it.internal && it.address) {
          let score = 0;
          const nm = String(name || '');
          if (/^(wlan|wifi|wi-fi|swlan|ap|wl)/i.test(nm)) score += 60;
          else if (/^(eth|en|ethernet|以太|本地连接|wlp)/i.test(nm)) score += 50;
          else if (/^(br|bridge|veth|bond)/i.test(nm)) score += 20;
          if (/^(rmnet|ccmni|pdp|wwan|tun|tap|ppp|dummy|sit|ip6|clat)/i.test(nm)) score -= 120;
          const seg = String(it.address).split('.');
          if (seg.length === 4) {
            const a = Number(seg[0]), b = Number(seg[1]);
            if (a === 192 && b === 168) score += 15;
            else if (a === 10) score += 12;
            else if (a === 172 && b >= 16 && b <= 31) score += 12;
            else if (a === 169 && b === 254) score -= 60;
          }
          cand.push({ address: it.address, score: score });
        }
      }
    }
  } catch (e) {}
  cand.sort(function (a, b) { return b.score - a.score; });
  const out = [];
  for (const c of cand) { if (out.indexOf(c.address) < 0) out.push(c.address); }
  if (!out.length) out.push('127.0.0.1');
  return out;
}

function makeCode() {
  return String(10000 + Math.floor(Math.random() * 90000));
}

function makeDefaultName(prefix) {
  return (prefix || '玩家') + String(1000 + Math.floor(Math.random() * 9000)).slice(-3);
}

function sanitizeMemberName(raw, fallback) {
  let n = String(raw == null ? '' : raw).replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (n.length > 10) n = n.slice(0, 10);
  if (!n) n = fallback || makeDefaultName('玩家');
  return n;
}

// v43: 同房间昵称必须唯一，避免两台手机默认昵称相同/克隆安装后聊天与送礼都显示同一个名字。
function uniqueMemberName(base, members, excludeId) {
  const clean = sanitizeMemberName(base, '玩家');
  const used = new Set();
  for (const m of (members || [])) {
    if (!m || (excludeId && m.id === excludeId)) continue;
    used.add(String(m.name || '').toLowerCase());
  }
  if (!used.has(clean.toLowerCase())) return clean;
  for (let i = 2; i < 100; i++) {
    const suffix = '·' + i;
    const head = clean.slice(0, Math.max(1, 10 - suffix.length));
    const cand = head + suffix;
    if (!used.has(cand.toLowerCase())) return cand;
  }
  return clean.slice(0, 7) + '·' + String(Date.now() % 1000);
}

function startLanCore(optsIn) {
  const opts = Object.assign({
    ctrlPort: Number(process.env.ETC_LAN_CTRL_PORT || 45911),
    gamePort: Number(process.env.ETC_LAN_GAME_PORT || 45912),
    discPort: Number(process.env.ETC_LAN_DISC_PORT || 45913),
    quiet: false
  }, optsIn || {});

  const S = {
    mode: 'idle',           // idle | host | client
    phase: 'idle',          // idle | lobby | playing | error
    code: '',
    hostId: 'host',
    myId: '',
    myName: '',
    hostName: '',
    error: '',
    members: [],            // [{id,name,host,ready,slot}] (host 端为准)
    leaveReqs: {},          // 对局中客户端退出申请 id -> {id,name,ts}
    chatLog: [],            // 最近 30 条对局内聊天
    start: null,            // {seq, startedAt, map, mode, hostId, humans:[{id,name,slot,vuh}]}
    seq: 0,
    snapSeq: 0,
    players: {},            // host 端聚合的最新玩家状态 id -> state
    world: { ghost: null, rooms: {}, ais: [], humans: [] },
    map: null,              // v44: 房主发布的服务端权威地图 {id,seed,spawn,rooms,hash,ready}
    roomClaims: {},         // v44: 动态选房认领 vuh -> humanId（先到先得）
    sseClients: new Set(),
    evSeq: 0,
    evLog: [],              // v40: 只保留最新 1 条 snapshot + 最近少量事件，避免多帧快照占满内存
    evBytes: 0,
    tcpClients: new Map(),  // id -> { socket, id, name, alive }
    tcpServer: null,
    udpServer: null,
    tcpReady: false,
    udpReady: false,
    tcpError: '',
    udpError: '',
    tcpAttempts: [],
    clientSocket: null,
    clientConnecting: false,
    hostInfo: null,
    tickTimer: null,
    nextClientId: 1,
    serverStartedAt: 0,
    logs: []
  };

  function log() {
    const line = '[lan_core ' + new Date().toISOString().slice(11, 19) + '] ' +
      Array.prototype.slice.call(arguments).map(function (x) { return typeof x === 'string' ? x : JSON.stringify(x); }).join(' ');
    if (!opts.quiet) { try { console.log(line); } catch (e) {} }
    S.logs.push(line);
    if (S.logs.length > 200) S.logs.shift();
  }

  function myLocalIp() {
    const ips = localIPv4List();
    return ips[0] || '127.0.0.1';
  }

  function roomSnapshot() {
    let myId = S.myId;
    if (S.mode === 'host') myId = 'host';
    return {
      v: PROTOCOL_VERSION,
      mode: S.mode,
      phase: S.phase,
      code: S.code,
      myId: myId,
      myName: S.myName,
      hostId: S.mode === 'host' ? 'host' : (S.hostInfo && S.hostInfo.hostId) || 'host',
      hostName: S.hostName,
      host: S.mode === 'host' ? myLocalIp() : (S.hostInfo && S.hostInfo.host) || '',
      port: S.mode === 'host' ? opts.gamePort : (S.hostInfo && S.hostInfo.port) || 0,
      tcpPort: S.mode === 'host' ? opts.gamePort : (S.hostInfo && S.hostInfo.port) || 0,
      tcpReady: S.mode === 'host' ? !!S.tcpReady : undefined,
      udpReady: S.mode === 'host' ? !!S.udpReady : undefined,
      netError: S.mode === 'host' ? (S.tcpError || S.udpError || '') : '',
      members: S.members.map(function (m) { return Object.assign({}, m); }),
      maxMembers: MAX_MEMBERS,
      start: S.start,
      map: S.map || (S.start && S.start.map) || null,
      pendingLeaves: S.mode === 'host' ? Object.keys(S.leaveReqs).map(function (k) { return Object.assign({}, S.leaveReqs[k]); }) : [],
      error: S.error,
      localIps: myLocalIp() === '127.0.0.1' ? [] : localIPv4List().filter(function (x) { return x !== '127.0.0.1'; })
    };
  }

  function pushSse(obj) {
    let js;
    try { js = JSON.stringify(obj); } catch (e) { return; }
    S.evSeq++;
    const isSnap = !!(obj && obj.type === 'snapshot');
    // v40 内存优化：全量 snapshot 每秒 20 帧，旧版把 600 条（含 600 帧大快照）全部缓存，
    // 低内存手机会直接 OOM 闪退。现在只保留最新 1 帧 snapshot，其余事件最多 160 条 / 1.2MB。
    if (isSnap) {
      for (let i = S.evLog.length - 1; i >= 0; i--) {
        if (S.evLog[i].data.indexOf('{"type":"snapshot"') === 0) S.evLog.splice(i, 1);
      }
      S.evLog.push({ seq: S.evSeq, data: js });
    } else {
      S.evLog.push({ seq: S.evSeq, data: js });
      if (S.evLog.length > 160) S.evLog.splice(0, S.evLog.length - 160);
    }
    // 统计/限制总字节，防止超长聊天/列表事件堆积
    let total = 0;
    for (let i = 0; i < S.evLog.length; i++) total += S.evLog[i].data.length + 24;
    while (total > 1250000 && S.evLog.length > 1) {
      const drop = S.evLog.shift();
      total -= drop.data.length + 24;
    }
    S.evBytes = total;
    const payload = 'data: ' + js + '\n\n';
    for (const res of Array.from(S.sseClients)) {
      try {
        // v40 背压保护：慢客户端（手机 WebView/代理）积压太多时丢弃旧的 snapshot，防止内存涨爆
        const buffered = res.writableLength || 0;
        if (buffered > 700000) { if (!isSnap) continue; if (buffered > 1600000) continue; }
        res.write(payload);
      } catch (e) { S.sseClients.delete(res); }
    }
  }

  function broadcastRoom() {
    const snap = roomSnapshot();
    pushSse({ type: 'roomState', room: snap });
    for (const c of S.tcpClients.values()) sendLine(c.socket, { type: 'roomState', room: snap });
  }

  function sendLine(sock, obj) {
    if (!sock || sock.destroyed) return;
    try { sock.write(JSON.stringify(obj) + '\n'); } catch (e) {}
  }

  function broadcastTcp(obj) {
    for (const c of S.tcpClients.values()) sendLine(c.socket, obj);
  }

  function setError(msg, pushNow) {
    S.error = msg || '';
    if (S.mode === 'client' || S.mode === 'host') {
      if (pushNow !== false) pushSse({ type: 'error', error: S.error, room: roomSnapshot() });
    }
  }

  // ---------------- host: UDP discovery ----------------
  function startHostUdp() {
    stopHostUdp();
    S.udpReady = false; S.udpError = '';
    return new Promise(function (resolve, reject) {
    try {
      const udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      S.udpServer = udp;
      let udpSettled = false;
      udp.on('error', function (e) {
        log('udp error', e.message);
        S.udpError = String(e && e.message ? e.message : e);
        if (!udpSettled) { udpSettled = true; reject(new Error('UDP 发现端口 ' + opts.discPort + ' 绑定失败：' + S.udpError)); }
      });
      udp.on('message', function (buf, rinfo) {
        try {
          const msg = safeJsonParse(buf.toString('utf8'), null);
          if (!msg || msg.t !== 'discover') return;
          if (msg.code && String(msg.code) !== S.code) return;
          if (S.mode !== 'host' || S.phase === 'idle') return;
          const reply = {
            t: 'room',
            v: PROTOCOL_VERSION,
            code: S.code,
            hostName: S.hostName,
            hostId: 'host',
            members: S.members.length,
            maxMembers: MAX_MEMBERS,
            tcpPort: opts.gamePort,
            host: myLocalIp(),
            ips: localIPv4List()
          };
          const data = Buffer.from(JSON.stringify(reply));
          udp.send(data, rinfo.port, rinfo.address, function () {});
        } catch (e) {}
      });
      udp.bind(opts.discPort, '0.0.0.0', function () {
        try { udp.setBroadcast(true); } catch (e) {}
        S.udpReady = true;
        if (!udpSettled) { udpSettled = true; resolve(opts.discPort); }
        log('host discovery udp ready', opts.discPort);
      });
    } catch (e) { log('startHostUdp failed', e.message); S.udpError = String(e && e.message ? e.message : e); reject(e); }
    });
  }

  function stopHostUdp() {
    if (S.udpServer) { try { S.udpServer.close(); } catch (e) {} S.udpServer = null; }
  }

  // ---------------- host: TCP server ----------------
  function handleHostSocket(sock) {
    sock.setNoDelay(true);
    sock.setKeepAlive(true, 4000);
    let buf = '';
    let client = null; // {id,name,socket}
    let closed = false;

    function cleanup() {
      if (closed) return;
      closed = true;
      if (client) {
        const id = client.id;
        const ent = S.tcpClients.get(id);
        if (ent) S.tcpClients.delete(id);
        const wasPlaying = S.phase === 'playing';
        const before = S.members.length;
        S.members = S.members.filter(function (m) { return m.id !== id; });
        delete S.players[id];
        if (S.leaveReqs[id]) delete S.leaveReqs[id];
        if (S.members.length !== before) {
          broadcastRoom();
          if (wasPlaying) {
            const ev = { type: 'evt', from: id, kind: 'playerLeft', data: { id: id, name: client.name } };
            pushSse(ev); broadcastTcp(ev);
          }
        }
        log('client disconnected', id);
      }
    }

    sock.on('data', function (chunk) {
      buf += chunk.toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        const msg = safeJsonParse(line, null);
        if (!msg) continue;
        if (!client) {
          if (msg.type === 'hello') {
            if (S.mode !== 'host' || S.phase !== 'lobby' || S.members.length >= MAX_MEMBERS) {
              sendLine(sock, { type: 'error', error: S.mode !== 'host' ? '房主房间已关闭' : (S.phase !== 'lobby' ? '对局已开始，无法加入' : '房间已满（最多 6 人）') });
              try { sock.end(); } catch (e) {}
              return;
            }
            const id = 'p' + (S.nextClientId++);
            const wantedName = sanitizeMemberName(msg.name, '玩家' + String(id).replace('p', ''));
            const name = uniqueMemberName(wantedName, S.members, null);
            client = { id: id, name: name, socket: sock };
            S.tcpClients.set(id, client);
            const member = { id: id, name: name, host: false, ready: false, slot: S.members.length };
            S.members.push(member);
            log('client joined', id, name, wantedName !== name ? ('(dedupe from ' + wantedName + ')') : '');
            sendLine(sock, { type: 'welcome', id: id, name: name, renamed: wantedName !== name, wantedName: wantedName, room: roomSnapshot(), serverTime: nowMs() });
            broadcastRoom();
          }
          continue;
        }
        if (msg.type === 'ready') {
          const m = S.members.find(function (x) { return x.id === client.id; });
          if (m) { m.ready = !!msg.ready; broadcastRoom(); }
        } else if (msg.type === 'signal') {
          handleSignal(client.id, msg.payload || msg);
        } else if (msg.type === 'leaveReq') {
          if (S.phase === 'playing' && client.id !== S.hostId) {
            S.leaveReqs[client.id] = { id: client.id, name: client.name, ts: nowMs() };
            sendLine(sock, { type: 'evt', kind: 'leavePending', data: {} });
            broadcastRoom();
          } else {
            try { sock.end(); } catch (e) {}
            cleanup();
          }
        } else if (msg.type === 'leave') {
          if (S.phase === 'playing' && client.id !== S.hostId) {
            S.leaveReqs[client.id] = { id: client.id, name: client.name, ts: nowMs() };
            sendLine(sock, { type: 'evt', kind: 'leavePending', data: {} });
            broadcastRoom();
          } else {
            try { sock.end(); } catch (e) {}
            cleanup();
          }
        } else if (msg.type === 'rename') {
          const want = sanitizeMemberName(msg.name, '');
          const mm = S.members.find(function (x) { return x.id === client.id; });
          if (mm && want) {
            const nn = uniqueMemberName(want, S.members, client.id);
            mm.name = nn; client.name = nn;
            sendLine(sock, { type: 'evt', kind: 'renamed', data: { id: client.id, name: nn, wanted: want, changed: nn !== want } });
            broadcastRoom();
          }
        } else if (msg.type === 'ping') {
          sendLine(sock, { type: 'pong', t: msg.t });
        }
      }
    });
    sock.on('error', function () { cleanup(); });
    sock.on('close', function () { cleanup(); });
    sock.on('end', function () { cleanup(); });
  }

  function startHostTcp() {
    stopHostTcp();
    S.tcpReady = false; S.tcpError = '';
    const preferred = Number(opts.gamePort) || 45912;
    const candidates = [preferred];
    for (let p = 45912; p <= 45932; p++) if (candidates.indexOf(p) < 0 && p !== Number(opts.discPort)) candidates.push(p);
    S.tcpAttempts = [];
    return new Promise(function (resolve, reject) {
      let idx = 0;
      function tryNext(lastErr) {
        if (S.mode !== 'host') { reject(new Error('房间已关闭')); return; }
        if (idx >= candidates.length) {
          S.tcpError = '所有对局端口（45912-45932）都无法监听：' + (lastErr && lastErr.message ? lastErr.message : lastErr);
          reject(new Error(S.tcpError));
          return;
        }
        const port = candidates[idx++];
        const srv = net.createServer(handleHostSocket);
        let settled = false;
        srv.on('error', function (e) {
          if (settled) return;
          settled = true;
          S.tcpAttempts.push(port + ':' + (e && e.code ? e.code : e && e.message));
          log('tcp listen failed port=' + port, e && e.message);
          try { srv.close(); } catch (x) {}
          if (e && (e.code === 'EADDRINUSE' || e.code === 'EACCES')) { tryNext(e); return; }
          S.tcpError = String(e && e.message ? e.message : e);
          reject(new Error('对局端口 ' + port + ' 监听失败：' + S.tcpError));
        });
        srv.listen(port, '0.0.0.0', function () {
          if (settled) { try { srv.close(); } catch (x) {} return; }
          settled = true;
          S.tcpServer = srv;
          S.tcpReady = true;
          S.serverStartedAt = nowMs();
          opts.gamePort = port;
          if (S.hostInfo) S.hostInfo.port = port;
          log('host tcp ready', port);
          resolve(port);
        });
      }
      tryNext(null);
    });
  }

  function stopHostTcp() {
    S.tcpReady = false;
    for (const c of S.tcpClients.values()) { try { c.socket.destroy(); } catch (e) {} }
    S.tcpClients.clear();
    if (S.tcpServer) { try { S.tcpServer.close(); } catch (e) {} S.tcpServer = null; }
  }

  // ---------------- host: incoming game signal ----------------
  function handleSignal(fromId, payload) {
    if (!payload || typeof payload !== 'object') return;
    const kind = payload.kind || payload.type;
    if (kind === 'player') {
      if (payload.data && typeof payload.data === 'object') {
        S.players[fromId] = payload.data;
      }
    } else if (kind === 'world') {
      if (fromId === 'host' && payload.data && typeof payload.data === 'object') {
        const d = payload.data;
        if (d.ghost) S.world.ghost = d.ghost;
        if (d.rooms && typeof d.rooms === 'object') S.world.rooms = d.rooms;
        if (Array.isArray(d.ais)) S.world.ais = d.ais;
        if (Array.isArray(d.humans)) S.world.humans = d.humans;
        if (Array.isArray(d.blocks)) S.world.blocks = d.blocks;
        if (typeof d.gpp === 'number' && isFinite(d.gpp)) S.world.gpp = d.gpp;
        if (d.ghostActive !== undefined) S.world.ghostActive = !!d.ghostActive;
        if (d.wallets && typeof d.wallets === 'object') S.world.wallets = d.wallets;
      }
    } else if (kind === 'mapInit') {
      // v44: 只接受房主生成的服务端权威地图；队员端只能按此地图进入同一局
      if (fromId !== 'host' || S.mode !== 'host' || !S.start) return;
      const d = payload.data || {};
      const rooms = Array.isArray(d.rooms) ? d.rooms : [];
      if (!rooms.length || rooms.length > 24) return;
      const cleanRooms = [];
      for (let i = 0; i < rooms.length; i++) {
        const r = rooms[i] || {};
        const v = Math.floor(Number(r.vuh));
        const bx = Number(r.bed && r.bed.x), by = Number(r.bed && r.bed.y);
        const dx = Number(r.door && r.door.x), dy = Number(r.door && r.door.y);
        if (!(v >= 0 && v < 24) || !isFinite(bx) || !isFinite(by) || !isFinite(dx) || !isFinite(dy)) return;
        // 坐标限定在合理游戏世界范围内，防止异常数据把客户端实体传送到地图外
        if (Math.abs(bx) > 20000 || Math.abs(by) > 20000 || Math.abs(dx) > 20000 || Math.abs(dy) > 20000) return;
        cleanRooms.push({ vuh: v, bed: { x: Math.round(bx), y: Math.round(by) }, door: { x: Math.round(dx), y: Math.round(dy) } });
      }
      const sp = d.spawn || {};
      const sx = Number(sp.x), sy = Number(sp.y);
      const spawn = (isFinite(sx) && isFinite(sy) && sx > 200 && sx < 4000 && sy > 200 && sy < 4000) ? { x: Math.round(sx), y: Math.round(sy) } : { x: 2025, y: 1935 };
      const mp = {
        id: String(d.id || 'classic').slice(0, 24),
        seed: Math.floor(Number(d.seed) || 1) >>> 0,
        spawn: spawn,
        rooms: cleanRooms,
        hash: String(d.hash || '').slice(0, 48),
        ready: true,
        hostId: 'host',
        ts: nowMs()
      };
      S.map = mp;
      S.start.map = { id: mp.id, seed: mp.seed, spawn: mp.spawn, rooms: mp.rooms, hash: mp.hash, ready: true };
      const ev = { type: 'evt', from: 'host', kind: 'mapInit', data: mp };
      pushSse(ev);
      broadcastTcp(ev);
      pushSse({ type: 'roomState', room: roomSnapshot() });
      log('map init', mp.id, 'rooms=' + mp.rooms.length, 'spawn=' + mp.spawn.x + ',' + mp.spawn.y, 'hash=' + mp.hash);
    } else if (kind === 'roomClaim') {
      // v44: 真人上床选房 → 服务端先到先得认领房间；房主端如发现该房间已被 AI 占用会发 roomClaimReject 回滚
      if (S.mode !== 'host' || S.phase !== 'playing' || !S.start) return;
      const d = payload.data || {};
      const hs = S.start.humans || [];
      if (!hs.some(function (h) { return h.id === fromId; })) return;
      const vuh = Math.floor(Number(d.vuh));
      if (!(vuh >= 0 && vuh < 24)) return;
      const cur = S.roomClaims[vuh];
      if (cur && cur !== fromId) {
        const rej = { type: 'evt', from: 'host', kind: 'roomClaimRejected', data: { id: fromId, vuh: vuh, error: '该房间已被其他玩家选择' } };
        pushSse(rej); broadcastTcp(rej);
        return;
      }
      // 同一个真人不能同时占两个房间
      for (const k of Object.keys(S.roomClaims)) {
        if (S.roomClaims[k] === fromId && Number(k) !== vuh) delete S.roomClaims[k];
      }
      S.roomClaims[vuh] = fromId;
      let hName = '';
      for (let i = 0; i < hs.length; i++) if (hs[i].id === fromId) { hs[i].vuh = vuh; hName = hs[i].name || ''; }
      const ev = { type: 'evt', from: 'host', kind: 'roomClaimed', data: { id: fromId, vuh: vuh, name: hName } };
      pushSse(ev); broadcastTcp(ev);
      pushSnapshotNow();
    } else if (kind === 'roomClaimReject') {
      // 房主端发现该房间实际已被 AI 躺占（或房主自己已上床），回滚这次认领
      if (S.mode !== 'host' || S.phase !== 'playing' || !S.start) return;
      if (fromId !== 'host') return;
      const d = payload.data || {};
      const vuh = Math.floor(Number(d.vuh));
      const hid = String(d.id || '');
      if (S.roomClaims[vuh] && S.roomClaims[vuh] === hid) {
        delete S.roomClaims[vuh];
        const hs = S.start.humans || [];
        for (let i = 0; i < hs.length; i++) if (hs[i].id === hid) hs[i].vuh = -1;
      }
      const ev = { type: 'evt', from: 'host', kind: 'roomClaimRejected', data: { id: hid, vuh: vuh, error: String(d.error || '该房间已被占用，请重新选择空房间') } };
      pushSse(ev); broadcastTcp(ev);
      pushSnapshotNow();
    } else if (kind === 'evt') {
      const ev = { type: 'evt', from: fromId, kind: payload.name || payload.evt || 'event', data: payload.data || {} };
      pushSse(ev);
      broadcastTcp(ev);
    } else if (kind === 'chat') {
      // v39: 真实局域网实时文字喊话（走房主内核广播到全部真人）
      const text = String((payload.data && payload.data.text) || payload.text || '').replace(/[\r\n]+/g, ' ').slice(0, 80);
      if (text) {
        let fromName = '';
        const mm = S.members.find(function (x) { return x.id === fromId; });
        if (mm) fromName = mm.name;
        if (!fromName) fromName = (fromId === S.hostId) ? (S.hostName || '房主') : fromId;
        const ev = { type: 'evt', from: fromId, kind: 'chat', data: { id: fromId, name: fromName, text: text, ts: nowMs() } };
        S.chatLog.push(ev.data);
        if (S.chatLog.length > 30) S.chatLog.splice(0, S.chatLog.length - 30);
        pushSse(ev);
        broadcastTcp(ev);
      }
    } else if (kind === 'giftReq') {
      const d = payload.data || {};
      const mm = S.members.find(function (x) { return x.id === fromId; });
      const ev = { type: 'evt', from: fromId, kind: 'giftReq', data: {
        from: fromId, fromName: mm ? mm.name : String(d.fromName || ''), to: String(d.to || ''), amount: Math.floor(Number(d.amount) || 0),
        unit: String(d.unit || 'gold1'), txid: String(d.txid || '')
      } };
      pushSse(ev);
      broadcastTcp(ev);
    } else if (kind === 'giftDone') {
      const d = payload.data || {};
      const ev = { type: 'evt', from: fromId, kind: 'giftDone', data: {
        from: String(d.from || ''), to: String(d.to || ''), amount: Math.floor(Number(d.amount) || 0), fromName: String(d.fromName || ''), toName: String(d.toName || ''),
        ok: !!d.ok, msg: String(d.msg || ''), unit: String(d.unit || 'gold1'), txid: String(d.txid || '')
      } };
      pushSse(ev);
      broadcastTcp(ev);
    } else if (kind === 'voice') {
      const d = payload.data || {};
      const pcm = String(d.pcm || '');
      if (!pcm || pcm.length > 16000) return; // 约 150ms 16k/16bit 单声道上限，防止超大包卡住内核
      let fromName = '';
      const mv = S.members.find(function (x) { return x.id === fromId; });
      if (mv) fromName = mv.name;
      if (!fromName) fromName = (fromId === S.hostId) ? (S.hostName || '房主') : fromId;
      const ev = { type: 'evt', from: fromId, kind: 'voice', data: {
        id: fromId, name: fromName, seq: Math.floor(Number(d.seq) || 0), sr: Math.floor(Number(d.sr) || 16000), pcm: pcm, ts: nowMs()
      } };
      pushSse(ev);
      broadcastTcp(ev);
    } else if (kind === 'syncNow') {
      pushSnapshotNow();
    }
  }

  function pushSnapshotNow() {
    if (S.mode !== 'host' || S.phase !== 'playing') return;
    S.snapSeq++;
    const snap = {
      type: 'snapshot',
      seq: S.snapSeq,
      t: nowMs(),
      players: S.players,
      world: S.world,
      humans: S.start ? S.start.humans : [],
      map: S.map || null
    };
    pushSse(snap);
    for (const c of S.tcpClients.values()) sendLine(c.socket, snap);
  }

  function startHostTick() {
    stopHostTick();
    S.tickTimer = setInterval(function () {
      if (S.mode !== 'host' || S.phase !== 'playing') return;
      pushSnapshotNow();
      // 心跳给 TCP 客户端，清理死连接
      for (const c of S.tcpClients.values()) {
        if (c.socket.destroyed) continue;
        try { c.socket.write(':ping\n'); } catch (e) {}
      }
    }, 50); // 20Hz 固定快照
  }

  function stopHostTick() {
    if (S.tickTimer) { clearInterval(S.tickTimer); S.tickTimer = null; }
  }

  // ---------------- host control ----------------
  function hostRoom(name) {
    // v41: 创建房间改为异步，必须先确认对局 TCP 与发现 UDP 都真正监听成功才返回房号；
    // 旧版异步 listen 失败仍返回房间号和 UDP 广播，导致加入方 UDP 能搜到、TCP 却 ECONNREFUSED。
    leaveAll(false);
    opts.gamePort = Number(opts.gamePort) || 45912;
    S.mode = 'host';
    S.phase = 'lobby';
    S.error = '';
    S.code = makeCode();
    S.myId = 'host';
    S.hostId = 'host';
    S.myName = sanitizeMemberName(name, makeDefaultName('房主'));
    S.hostName = S.myName;
    S.members = [{ id: 'host', name: S.myName, host: true, ready: true, slot: 0 }];
    S.leaveReqs = {};
    S.chatLog = [];
    S.start = null;
    S.players = {};
    S.world = { ghost: null, rooms: {}, ais: [], humans: [] };
    S.hostInfo = { host: myLocalIp(), port: opts.gamePort, hostId: 'host' };
    S.nextClientId = 1;
    S.tcpReady = false; S.udpReady = false; S.tcpError = ''; S.udpError = '';
    return startHostTcp().then(function (port) {
      return startHostUdp().then(function () {
        S.hostInfo = { host: myLocalIp(), port: port, hostId: 'host' };
        startHostTick();
        const snap = roomSnapshot();
        log('room created', S.code, S.myName, 'port', port);
        pushSse({ type: 'roomState', room: snap });
        return snap;
      });
    }).catch(function (e) {
      const msg = e && e.message ? e.message : String(e);
      log('hostRoom failed', msg);
      // 清理失败状态，避免留下半开房间（UDP 活着但 TCP 没监听）
      try { leaveAll(false); } catch (x) {}
      S.error = msg;
      throw new Error(msg);
    });
  }

  function hostReadyAll() {
    return S.members.every(function (m) { return m.host || m.ready; });
  }

  function hostStart() {
    if (S.mode !== 'host') return { ok: false, error: '只有房主可以开始对局' };
    if (S.phase !== 'lobby') return { ok: false, error: '当前不在大厅阶段' };
    if (!hostReadyAll()) {
      const waiting = S.members.filter(function (m) { return !m.host && !m.ready; }).map(function (m) { return m.name; });
      return { ok: false, error: '还有玩家未准备：' + waiting.join('、') };
    }
    // v44: slot 只表示座位/身份；真人初始 vuh=-1（未选房），全部从地图中央集合点出生后自由选房
    S.members.forEach(function (m, idx) { m.slot = idx; });
    const humans = S.members.map(function (m) {
      return { id: m.id, name: m.name, slot: m.slot, vuh: -1 };
    });
    const start = {
      seq: Math.max(nowMs(), ((S.start && S.start.seq) || 0) + 1),
      startedAt: nowMs(),
      map: { id: 'classic', seed: (Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0, spawn: { x: 2025, y: 1935 }, rooms: [], hash: '', ready: false },
      mode: 'normal',
      hostId: 'host',
      hostName: S.hostName,
      code: S.code,
      humans: humans
    };
    S.start = start;
    S.map = null;
    S.roomClaims = {};
    S.phase = 'playing';
    S.leaveReqs = {};
    S.chatLog = [];
    S.players = {};
    S.world = { ghost: null, rooms: {}, ais: [], humans: [] };
    S.snapSeq = 0;
    log('match started', S.code, humans.map(function (h) { return h.name + '#slot' + h.slot + '->vuh' + h.vuh; }).join(','));
    const snap = roomSnapshot();
    pushSse({ type: 'start', start: start, room: snap });
    pushSse({ type: 'roomState', room: snap });
    for (const c of S.tcpClients.values()) {
      sendLine(c.socket, { type: 'start', start: start, room: snap });
      sendLine(c.socket, { type: 'roomState', room: snap });
    }
    return { ok: true, start: start, room: snap };
  }

  function returnToLobby() {
    if (S.mode !== 'host') return { ok: false, error: '只有房主可以返回大厅' };
    if (S.phase !== 'playing') return { ok: true, room: roomSnapshot() };
    S.phase = 'lobby';
    S.leaveReqs = {};
    S.chatLog = [];
    S.start = null;
    S.map = null;
    S.roomClaims = {};
    S.players = {};
    S.world = { ghost: null, rooms: {}, ais: [], humans: [] };
    S.snapSeq = 0;
    S.error = '';
    S.members.forEach(function (m) { if (!m.host) m.ready = false; });
    broadcastRoom();
    log('returned to lobby', S.code);
    return { ok: true, room: roomSnapshot() };
  }

  function leaveAll(push) {
    // v39: 房主解散/退出时先明确通知所有队员，让队员立刻退出对局并回到联机页
    if (S.mode === 'host' && S.tcpClients && S.tcpClients.size) {
      const closedEv = { type: 'evt', kind: 'hostClosed', data: {} };
      for (const c of S.tcpClients.values()) { try { sendLine(c.socket, closedEv); } catch (e) {} }
      try { pushSse(closedEv); } catch (e2) {}
    }
    stopHostTick();
    stopHostUdp();
    stopHostTcp();
    if (S.clientSocket) { try { S.clientSocket.destroy(); } catch (e) {} S.clientSocket = null; }
    S.mode = 'idle';
    S.phase = 'idle';
    S.code = '';
    S.error = '';
    S.members = [];
    S.leaveReqs = {};
    S.chatLog = [];
    S.start = null;
    S.map = null;
    S.roomClaims = {};
    S.players = {};
    S.world = { ghost: null, rooms: {}, ais: [], humans: [] };
    S.evLog = []; S.evBytes = 0;
    S.myId = '';
    S.hostId = 'host';
    S.hostInfo = null;
    S.snapSeq = 0;
    if (push !== false) pushSse({ type: 'roomState', room: roomSnapshot() });
  }

  // ---------------- client: discovery / join ----------------
  function discoverRooms(queryCode, timeoutMs) {
    return new Promise(function (resolve) {
      const found = new Map();
      let sock;
      let finished = false;
      const nonce = 'd' + nowMs() + Math.floor(Math.random() * 100000);
      function finish() {
        if (finished) return;
        finished = true;
        try { sock.close(); } catch (e) {}
        resolve(Array.from(found.values()));
      }
      try {
        sock = dgram.createSocket({ type: 'udp4' });
        sock.on('error', function () { finish(); });
        sock.on('message', function (buf, rinfo) {
          const msg = safeJsonParse(buf.toString('utf8'), null);
          if (!msg || msg.t !== 'room') return;
          if (queryCode && String(msg.code) !== String(queryCode)) return;
          const key = String(msg.code || '') + ':' + (msg.tcpPort || '') + ':' + String(msg.hostName || '');
          const host = rinfo.address || msg.host || '';
          const prev = found.get(key);
          const next = {
            code: String(msg.code || ''),
            hostName: String(msg.hostName || ''),
            members: Number(msg.members) || 0,
            maxMembers: Number(msg.maxMembers) || MAX_MEMBERS,
            tcpPort: Number(msg.tcpPort) || 0,
            host: host,
            ips: Array.isArray(msg.ips) ? msg.ips : [],
            addr: rinfo.address || ''
          };
          // 同一房间经 127.0.0.1 和局域网网卡会各回一条：按 房号+端口+房主昵称 去重，优先保留局域网地址
          if (!prev || (prev.addr === '127.0.0.1' && rinfo.address !== '127.0.0.1')) found.set(key, next);
        });
        sock.bind(0, '0.0.0.0', function () {
          const req = Buffer.from(JSON.stringify({ t: 'discover', code: queryCode || '', nonce: nonce }));
          const targets = new Set(['127.0.0.1', '255.255.255.255']);
          try {
            const ifs = os.networkInterfaces();
            for (const name of Object.keys(ifs)) {
              for (const it of ifs[name] || []) {
                if (it && it.family === 'IPv4' && !it.internal && it.address) {
                  targets.add(it.address);
                  const seg = String(it.address).split('.');
                  if (seg.length === 4) targets.add(seg[0] + '.' + seg[1] + '.' + seg[2] + '.255');
                }
              }
            }
          } catch (e) {}
          try { sock.setBroadcast(true); } catch (e) {}
          function sendProbe() {
            for (const t of targets) {
              try { sock.send(req, opts.discPort, t, function () {}); } catch (e) {}
            }
          }
          sendProbe();
          // v39: 局域网 UDP 可能丢包；连续补发 3 次探测，Android 手机也能更快发现房间
          setTimeout(sendProbe, 300);
          setTimeout(sendProbe, 760);
          setTimeout(sendProbe, 1280);
          setTimeout(sendProbe, 1750);
          setTimeout(sendProbe, 2200);
        });
      } catch (e) { finish(); return; }
      setTimeout(finish, timeoutMs || 2400);
    });
  }

  function joinClient(payload, done) {
    const name = String(payload.name || makeDefaultName('玩家')).slice(0, 16);
    const code = String(payload.code || '').replace(/[^0-9]/g, '').slice(0, 5);
    let finished = false;
    let lastError = '';
    function finish(res) {
      if (finished) return;
      finished = true;
      try { done && done(res); } catch (e) {}
    }
    function normalizeHost(h) { return String(h || '').replace(/^::ffff:/, ''); }
    function candidatesFromInfo(info, out, seen) {
      if (!info) return;
      const port = Number(info.port || info.tcpPort) || 0;
      if (!port) return;
      const hosts = [];
      if (info.host) hosts.push(normalizeHost(info.host));
      if (Array.isArray(info.ips)) for (const ip of info.ips) hosts.push(normalizeHost(ip));
      if (Array.isArray(info.addrs)) for (const ip of info.addrs) hosts.push(normalizeHost(ip));
      for (const h of hosts) {
        if (!h || h === '0.0.0.0' || h === '::1') continue;
        const key = h + ':' + port;
        if (seen[key]) continue;
        seen[key] = true;
        out.push({ host: h, port: port, code: String(info.code || code), hostName: info.hostName || '', hostId: info.hostId || 'host' });
      }
    }
    function tryCandidate(cand, cb) {
      leaveAll(false);
      S.mode = 'client';
      S.phase = 'lobby';
      S.myName = name;
      S.code = String(cand.code || code);
      S.hostName = cand.hostName || '';
      S.error = '';
      S.hostInfo = { host: cand.host, port: cand.port, hostId: cand.hostId || 'host', code: S.code };
      S.members = [];
      S.start = null;
      S.players = {};
      S.world = { ghost: null, rooms: {}, ais: [], humans: [] };
      log('join try', cand.host + ':' + cand.port, 'code=' + S.code);
      connectClientSocket(cand.host, cand.port, name, function (result) {
        if (result && result.ok) { cb(null, result); return; }
        const em = (result && result.error) || '连接失败';
        S.mode = 'idle'; S.phase = 'idle';
        try { if (S.clientSocket) { S.clientSocket.destroy(); S.clientSocket = null; } } catch (e) {}
        cb(em, null);
      });
    }
    function tryList(list, next) {
      let i = 0;
      function step() {
        if (finished) return;
        if (i >= list.length) { next(); return; }
        const cand = list[i++];
        tryCandidate(cand, function (err, res) {
          if (res) { finish(res); return; }
          lastError = err || lastError;
          step();
        });
      }
      step();
    }
    const initial = [], seen = {};
    if (payload.host && payload.port) {
      candidatesFromInfo({ host: payload.host, port: payload.port, ips: payload.ips || [], code: code, hostName: payload.hostName || '' }, initial, seen);
    }
    // 手动输入房号：必须每次现场 UDP 发现房主，避免使用过期 IP/端口
    function discoverThen() {
      discoverRooms(code, 3000).then(function (list) {
        if (!list.length) {
          if (lastError) {
            finish({ ok: false, error: '连接房主失败：' + lastError + '（UDP 重搜也未找到房号 ' + (code || '') + '，请确认房主仍在大厅并关闭 AP 隔离）' });
          } else if (code) {
            finish({ ok: false, error: '未找到房号 ' + code + ' 的房间：请确认同一 Wi-Fi、房主已创建房间且未开 AP 隔离' });
          } else {
            finish({ ok: false, error: '附近没有发现房间：请确认同一 Wi-Fi 且房主已创建房间', hosts: [] });
          }
          return;
        }
        // 优先非回环地址（跨设备）；同机测试时 127 也可用
        const fresh = [], seen2 = {};
        list.sort(function (a, b) { return (a.host === '127.0.0.1' ? 1 : 0) - (b.host === '127.0.0.1' ? 1 : 0); });
        for (const info of list) {
          const tmp = [];
          candidatesFromInfo({ host: info.host, port: info.tcpPort, ips: info.ips, code: info.code, hostName: info.hostName }, tmp, seen2);
          for (const c of tmp) {
            const key = c.host + ':' + c.port;
            if (!seen[key] && !seen2[key]) { /* keep */ }
            fresh.push(c);
          }
        }
        // 去掉已经失败过的相同 host:port，追加新发现的其它地址
        const retry = fresh.filter(function (c) { return !seen[c.host + ':' + c.port]; });
        if (!retry.length) {
          finish({ ok: false, error: '连接房主失败：' + (lastError || '房主端口不可达') + '；请确认房主仍在房间内、电脑防火墙已放行 45912 端口并刷新附近房间' });
          return;
        }
        for (const c of retry) seen[c.host + ':' + c.port] = true;
        tryList(retry, function () {
          finish({ ok: false, error: '连接房主失败：' + (lastError || '房主可能已解散房间') + '；请确认同一 Wi-Fi 且房主仍在大厅' });
        });
      }).catch(function (e) {
        finish({ ok: false, error: '搜索房间失败：' + (e && e.message ? e.message : e) });
      });
    }
    if (initial.length) {
      for (const c of initial) seen[c.host + ':' + c.port] = true;
      tryList(initial, discoverThen);
    } else {
      discoverThen();
    }
  }

  function connectClientSocket(host, port, name, done) {
    let settled = false;
    let buf = '';
    function finish(res) {
      if (settled) return;
      settled = true;
      if (done) { try { done(res); } catch (e) {} }
    }
    let sock;
    try { sock = net.connect({ host: host, port: Number(port) }); } catch (e) {
      finish({ ok: false, error: '连接房主失败：' + e.message });
      return;
    }
    S.clientSocket = sock;
    sock.setNoDelay(true);
    sock.setKeepAlive(true, 4000);
    const timer = setTimeout(function () {
      if (!settled) {
        try { sock.destroy(); } catch (e) {}
        S.mode = 'idle'; S.phase = 'idle'; S.clientSocket = null;
        finish({ ok: false, error: '连接房主超时：请检查同一 Wi-Fi 或房主是否已解散房间' });
      }
    }, 5000);
    sock.on('connect', function () {
      sendLine(sock, { type: 'hello', name: name, v: PROTOCOL_VERSION });
    });
    sock.on('data', function (chunk) {
      buf += chunk.toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line || line[0] === ':') continue;
        const msg = safeJsonParse(line, null);
        if (!msg) continue;
        if (msg.type === 'welcome') {
          S.myId = msg.id || '';
          S.members = (msg.room && msg.room.members) || [];
          {
            const meW = S.members.find(function (x) { return x.id === S.myId; });
            S.myName = msg.name || (meW && meW.name) || S.myName;
          }
          S.start = (msg.room && msg.room.start) || null;
          S.phase = (msg.room && msg.room.phase) || 'lobby';
          S.code = (msg.room && msg.room.code) || S.code;
          S.hostName = (msg.room && msg.room.hostName) || S.hostName;
          if (msg.room && msg.room.hostId) S.hostInfo.hostId = msg.room.hostId;
          const snap = roomSnapshot();
          pushSse({ type: 'roomState', room: snap });
          clearTimeout(timer);
          finish({ ok: true, room: snap });
        } else if (msg.type === 'roomState') {
          if (msg.room) {
            S.members = msg.room.members || [];
            S.phase = msg.room.phase || S.phase;
            S.code = msg.room.code || S.code;
            S.hostName = msg.room.hostName || S.hostName;
            S.start = msg.room.start || S.start;
            const meC = S.members.find(function (x) { return x.id === S.myId; });
            if (meC && meC.name) S.myName = meC.name;
          }
          pushSse({ type: 'roomState', room: roomSnapshot() });
        } else if (msg.type === 'start') {
          S.start = msg.start || S.start;
          S.phase = 'playing';
          if (msg.room && Array.isArray(msg.room.members)) S.members = msg.room.members;
          S.players = {};
          S.world = { ghost: null, rooms: {}, ais: [], humans: [] };
          pushSse({ type: 'start', start: S.start, room: roomSnapshot() });
        } else if (msg.type === 'snapshot') {
          pushSse(msg);
        } else if (msg.type === 'evt') {
          if (msg.kind === 'leaveApproved' || msg.kind === 'hostClosed') {
            // 房主同意退出 / 房主解散：客户端立即清理本地会话并通知前端退出对局
            clearTimeout(timer);
            if (S.clientSocket === sock) S.clientSocket = null;
            S.mode = 'idle'; S.phase = 'idle'; S.members = []; S.leaveReqs = {}; S.start = null; S.myId = '';
            S.players = {}; S.world = { ghost: null, rooms: {}, ais: [], humans: [] };
            pushSse(msg);
            pushSse({ type: 'roomState', room: roomSnapshot() });
            settled = true;
            try { sock.destroy(); } catch (eLv) {}
            return;
          }
          pushSse(msg);
        } else if (msg.type === 'error') {
          S.error = msg.error || '房间错误';
          pushSse({ type: 'error', error: S.error });
          if (!settled) {
            clearTimeout(timer);
            try { sock.destroy(); } catch (eErrSock) {}
            if (S.clientSocket === sock) S.clientSocket = null;
            S.mode = 'idle'; S.phase = 'idle'; S.members = []; S.start = null; S.myId = '';
            finish({ ok: false, error: S.error });
          }
        }
      }
    });
    function onDown(err) {
      clearTimeout(timer);
      const wasMode = S.mode;
      const wasPhase = S.phase;
      if (S.clientSocket === sock) S.clientSocket = null;
      if (!settled) {
        S.mode = 'idle'; S.phase = 'idle'; S.members = []; S.start = null; S.myId = '';
        finish({ ok: false, error: '连接房主失败：' + (err && err.message ? err.message : '房主可能已关闭房间') });
        return;
      }
      if (wasMode === 'client' && S.myId) {
        S.mode = 'idle'; S.phase = 'idle'; S.members = []; S.start = null; S.error = '与房主的连接已断开'; S.myId = '';
        pushSse({ type: 'roomState', room: roomSnapshot() });
        pushSse({ type: 'error', error: S.error });
        pushSse({ type: 'evt', kind: 'disconnected', data: {} });
      }
    }
    sock.on('error', function (e) { onDown(e); });
    sock.on('close', function () { onDown(null); });
  }

  // ---------------- client control ----------------
  function clientSend(obj) {
    if (!S.clientSocket || S.clientSocket.destroyed) return false;
    try { sendLine(S.clientSocket, obj); return true; } catch (e) { return false; }
  }

  // ---------------- HTTP control API ----------------
  function respondJson(res, code, obj) {
    let body;
    try { body = JSON.stringify(obj); } catch (e) { body = JSON.stringify({ ok: false, error: 'serialize failed' }); }
    const buf = Buffer.from(body, 'utf8');
    res.writeHead(code, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': buf.length,
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Private-Network': 'true',
      'Cache-Control': 'no-store'
    });
    res.end(buf);
  }

  function handleCmd(body, res) {
    const cmd = body && body.cmd;
    if (!cmd) return respondJson(res, 400, { ok: false, error: 'missing cmd' });
    if (cmd === 'host') {
      Promise.resolve().then(function () { return hostRoom(body.name); }).then(function (snap) {
        respondJson(res, 200, { ok: true, room: snap });
      }).catch(function (e) {
        respondJson(res, 200, { ok: false, error: '创建房间失败：' + (e && e.message ? e.message : e) });
      });
      return;
    }
    if (cmd === 'discover') {
      discoverRooms(body.code || '', body.timeout || 900).then(function (hosts) {
        respondJson(res, 200, { ok: true, hosts: hosts });
      });
      return;
    }
    if (cmd === 'join') {
      joinClient(body, function (result) {
        if (result.ok) respondJson(res, 200, result);
        else respondJson(res, 200, result);
      });
      return;
    }
    if (cmd === 'leave') {
      if (S.mode === 'client') {
        if (S.phase === 'playing') {
          // v39: 对局中队员不能直接退出，先向房主发送退出申请
          const sent = clientSend({ type: 'leaveReq' });
          return respondJson(res, 200, { ok: true, pending: true, room: roomSnapshot(), sent: sent });
        }
        if (S.clientSocket) { try { sendLine(S.clientSocket, { type: 'leave' }); S.clientSocket.end(); } catch (e) {} }
      }
      leaveAll(true);
      return respondJson(res, 200, { ok: true, room: roomSnapshot() });
    }
    if (cmd === 'leaveApprove') {
      if (S.mode !== 'host') return respondJson(res, 200, { ok: false, error: '只有房主可以审批退出申请' });
      const tid = String(body.id || '');
      const req = S.leaveReqs[tid];
      if (!req) return respondJson(res, 200, { ok: false, error: '该退出申请已失效' });
      if (!body.approve) {
        delete S.leaveReqs[tid];
        const cc = S.tcpClients.get(tid);
        if (cc) sendLine(cc.socket, { type: 'evt', kind: 'leaveDenied', data: { msg: '房主拒绝了你的退出申请' } });
        broadcastRoom();
        return respondJson(res, 200, { ok: true, approved: false, room: roomSnapshot() });
      }
      delete S.leaveReqs[tid];
      const cc = S.tcpClients.get(tid);
      const wasPlaying = S.phase === 'playing';
      if (cc) {
        sendLine(cc.socket, { type: 'evt', kind: 'leaveApproved', data: { msg: '房主已同意你退出对局' } });
        try { setTimeout(function () { try { cc.socket.end(); } catch (e) {} }, 120); } catch (e2) {}
      }
      const beforeN = S.members.length;
      S.members = S.members.filter(function (m) { return m.id !== tid; });
      delete S.players[tid];
      broadcastRoom();
      if (wasPlaying && S.members.length !== beforeN) {
        const ev = { type: 'evt', from: tid, kind: 'playerLeft', data: { id: tid, name: req.name || '' } };
        pushSse(ev); broadcastTcp(ev);
      }
      return respondJson(res, 200, { ok: true, approved: true, room: roomSnapshot() });
    }
    if (cmd === 'rename') {
      const nn = String(body.name || '').replace(/\s+/g, '').slice(0, 10);
      if (!nn) return respondJson(res, 200, { ok: false, error: '昵称不能为空' });
      if (S.mode === 'host') {
        const hn = uniqueMemberName(nn, S.members, 'host');
        S.myName = hn; S.hostName = hn;
        const hm = S.members.find(function (m) { return m.id === 'host'; });
        if (hm) hm.name = hn;
        broadcastRoom();
        return respondJson(res, 200, { ok: true, room: roomSnapshot(), name: hn, renamed: hn !== nn });
      }
      if (S.mode === 'client') {
        S.myName = nn;
        const sent = clientSend({ type: 'rename', name: nn });
        return respondJson(res, 200, { ok: !!sent, sent: sent });
      }
      return respondJson(res, 200, { ok: false, error: '当前未加入房间' });
    }
    if (cmd === 'ready') {
      if (S.mode === 'host') return respondJson(res, 200, { ok: true, room: roomSnapshot() });
      if (S.mode === 'client') {
        clientSend({ type: 'ready', ready: !!body.ready });
        return respondJson(res, 200, { ok: true });
      }
      return respondJson(res, 200, { ok: false, error: '当前未加入房间' });
    }
    if (cmd === 'start') {
      const r = hostStart();
      return respondJson(res, 200, r);
    }
    if (cmd === 'lobby') {
      const r = returnToLobby();
      return respondJson(res, 200, r);
    }
    if (cmd === 'batch') {
      const items = Array.isArray(body.items) ? body.items : [];
      let n = 0;
      for (let bi = 0; bi < items.length; bi++) {
        const item = items[bi];
        if (!item || (item.cmd !== 'signal' && !item.kind)) continue;
        const payload = item.payload || item.data || item;
        if (S.mode === 'host') { handleSignal('host', payload); n++; }
        else if (S.mode === 'client') { if (clientSend({ type: 'signal', payload: payload })) n++; }
      }
      return respondJson(res, 200, { ok: true, count: n });
    }
    if (cmd === 'signal') {
      const payload = body.payload || body.data || null;
      if (S.mode === 'host') {
        handleSignal('host', payload);
        return respondJson(res, 200, { ok: true });
      }
      if (S.mode === 'client') {
        const ok = clientSend({ type: 'signal', payload: payload });
        return respondJson(res, 200, ok ? { ok: true } : { ok: false, error: '与房主连接已断开' });
      }
      return respondJson(res, 200, { ok: false, error: '未联机' });
    }
    if (cmd === 'room') {
      return respondJson(res, 200, { ok: true, room: roomSnapshot() });
    }
    return respondJson(res, 400, { ok: false, error: 'unknown cmd: ' + cmd });
  }

  const httpServer = http.createServer(function (req, res) {
    try {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'Content-Type',
          'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
          'Access-Control-Allow-Private-Network': 'true',
          'Access-Control-Max-Age': '600'
        });
        res.end();
        return;
      }
      if (req.method === 'GET' && u.pathname === '/api/health') {
        return respondJson(res, 200, {
          ok: true, app: 'etc-lan', v: PROTOCOL_VERSION, node: process.version, platform: process.platform, arch: process.arch,
          mode: S.mode, phase: S.phase, ctrlPort: opts.ctrlPort, gamePort: opts.gamePort, discPort: opts.discPort,
          tcpReady: !!S.tcpReady, udpReady: !!S.udpReady, tcpError: S.tcpError || '', udpError: S.udpError || '',
          tcpAttempts: S.tcpAttempts || [], uptime: Math.round(process.uptime())
        });
      }
      if (req.method === 'GET' && u.pathname === '/api/room') {
        return respondJson(res, 200, { ok: true, room: roomSnapshot() });
      }
      if (req.method === 'GET' && u.pathname === '/api/log') {
        return respondJson(res, 200, { ok: true, logs: S.logs });
      }
      if (req.method === 'GET' && u.pathname === '/api/poll') {
        // Android 原生桥轮询：纯文本逐行返回，避免 SSE/chunked/系统代理问题
        let cur = Number(u.searchParams.get('cursor') || 0) || 0;
        let max = Number(u.searchParams.get('max') || 60) || 60;
        if (max < 1) max = 1; if (max > 120) max = 120;
        const picked = [];
        for (const e of S.evLog) {
          if (e.seq > cur) {
            picked.push(e);
            if (picked.length >= max) break;
          }
        }
        let nextCur = S.evSeq;
        if (picked.length) nextCur = picked[picked.length - 1].seq;
        let body = 'CURSOR ' + nextCur + '\n';
        for (const e of picked) body += e.data + '\n';
        const buf = Buffer.from(body, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Length': buf.length,
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-store'
        });
        res.end(buf);
        return;
      }
      if (req.method === 'GET' && u.pathname === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-store',
          'Connection': 'keep-alive',
          'Access-Control-Allow-Origin': '*'
        });
        try { res.write('retry: 800\n\n'); } catch (e) {}
        S.sseClients.add(res);
        try { res.write('data: ' + JSON.stringify({ type: 'roomState', room: roomSnapshot() }) + '\n\n'); } catch (e) {}
        const keep = setInterval(function () { try { res.write(':keep\n\n'); } catch (e) {} }, 10000);
        req.on('close', function () { clearInterval(keep); S.sseClients.delete(res); });
        return;
      }
      if (req.method === 'POST' && u.pathname === '/api/cmd') {
        let bodyRaw = '';
        req.on('data', function (d) { bodyRaw += d.toString('utf8'); if (bodyRaw.length > 600000) req.destroy(); });
        req.on('end', function () {
          const body = safeJsonParse(bodyRaw, {});
          try { handleCmd(body, res); } catch (e) { respondJson(res, 500, { ok: false, error: String(e && e.message ? e.message : e) }); }
        });
        return;
      }
      respondJson(res, 404, { ok: false, error: 'not found' });
    } catch (e) {
      respondJson(res, 500, { ok: false, error: String(e && e.message ? e.message : e) });
    }
  });

  let listenRetries = 0;
  let readyResolve = null, readyReject = null;
  const ready = new Promise(function (resolve, reject) { readyResolve = resolve; readyReject = reject; });
  httpServer.on('error', function (e) {
    if (e && e.code === 'EADDRINUSE' && listenRetries < 4) {
      listenRetries++;
      log('ctrl port in use, retry', opts.ctrlPort, listenRetries);
      setTimeout(function () { try { httpServer.listen(opts.ctrlPort, '127.0.0.1'); } catch (x) {} }, 300);
    } else {
      log('ctrl server error', e && e.message);
      try { readyReject(e); } catch (x2) {}
    }
  });
  httpServer.listen(opts.ctrlPort, '127.0.0.1', function () {
    log('control http ready', opts.ctrlPort, 'pid', process.pid);
    try { readyResolve(opts.ctrlPort); } catch (x3) {}
  });

  const api = {
    opts: opts,
    state: S,
    ctrlPort: opts.ctrlPort,
    ready: ready,
    stop: function () {
      leaveAll(false);
      try { httpServer.close(); } catch (e) {}
    },
    hostRoom: hostRoom,
    start: hostStart
  };
  return api;
}

if (require.main === module || process.env.ETC_LAN_AUTOSTART === '1') {
  const opts = parseArgs(process.argv);
  const api = startLanCore(opts);
  if (api && api.ready && api.ready.catch) api.ready.catch(function (e) { try { console.error('[lan_core] fatal listen error', e && e.message ? e.message : e); } catch (x) {} });
}

module.exports = { startLanCore: startLanCore, parseArgs: parseArgs, MAX_MEMBERS: MAX_MEMBERS };