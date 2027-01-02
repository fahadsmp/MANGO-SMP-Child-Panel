'use strict';
// Live Minecraft Java & Bedrock server status service.
// Queries mcsrvstat.us v3 over HTTPS with a direct TCP SLP / UDP RakNet fallback, cached for 30s.
// Never returns fake player counts: unconfigured or unreachable servers report honestly.
const net = require('net');
const dgram = require('dgram');
const S = require('./secure');
const db = require('./db');

const CACHE_TTL = 30 * 1000;
const cache = new Map();

function varint(n) {
  const out = [];
  let v = n >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v) b |= 0x80;
    out.push(b);
  } while (v);
  return Buffer.from(out);
}

function readVarint(buf, offset) {
  let num = 0; let shift = 0; let pos = offset;
  while (pos < buf.length) {
    const b = buf[pos++];
    num |= (b & 0x7f) << shift;
    if (!(b & 0x80)) return { value: num, next: pos };
    shift += 7;
    if (shift > 35) return null;
  }
  return null;
}

function stripMotd(raw) {
  if (!raw) return '';
  if (Array.isArray(raw)) return raw.map((x) => String(x || '').replace(/§[0-9a-fk-or]/gi, '')).join(' ').trim();
  if (typeof raw === 'object') {
    const parts = [];
    if (raw.text) parts.push(raw.text);
    if (Array.isArray(raw.extra)) parts.push(...raw.extra.map((x) => (typeof x === 'string' ? x : x && x.text ? x.text : '')));
    return parts.join('').replace(/§[0-9a-fk-or]/gi, '').trim();
  }
  return String(raw).replace(/§[0-9a-fk-or]/gi, '').trim();
}

function pingJavaSlp(host, port, timeoutMs = 2500) {
  return new Promise((resolve) => {
    const started = Date.now();
    let done = false;
    const finish = (val) => { if (done) return; done = true; try { sock.destroy(); } catch (_) {} resolve(val); };
    const sock = net.connect({ host, port });
    sock.setTimeout(timeoutMs);
    let buf = Buffer.alloc(0);

    sock.on('connect', () => {
      const hostBuf = Buffer.from(host, 'utf8');
      const hsBody = Buffer.concat([
        varint(0x00),
        varint(765),
        varint(hostBuf.length),
        hostBuf,
        Buffer.from([(port >> 8) & 0xff, port & 0xff]),
        varint(1),
      ]);
      const hsPacket = Buffer.concat([varint(hsBody.length), hsBody]);
      const statusReq = Buffer.from([1, 0]);
      sock.write(Buffer.concat([hsPacket, statusReq]));
    });

    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const pktLen = readVarint(buf, 0);
      if (!pktLen || buf.length < pktLen.next + pktLen.value) return;
      const pktId = readVarint(buf, pktLen.next);
      if (!pktId || pktId.value !== 0) return finish(null);
      const strLen = readVarint(buf, pktId.next);
      if (!strLen || buf.length < strLen.next + strLen.value) return;
      try {
        const json = JSON.parse(buf.slice(strLen.next, strLen.next + strLen.value).toString('utf8'));
        finish({
          online: true,
          playersOnline: json.players && Number.isFinite(json.players.online) ? json.players.online : null,
          playersMax: json.players && Number.isFinite(json.players.max) ? json.players.max : null,
          version: (json.version && json.version.name) || null,
          motd: stripMotd(json.description),
          latencyMs: Date.now() - started,
          source: 'slp',
        });
      } catch (_) {
        finish(null);
      }
    });

    sock.on('timeout', () => finish(null));
    sock.on('error', () => finish(null));
  });
}

function pingBedrockRaknet(host, port, timeoutMs = 2000) {
  return new Promise((resolve) => {
    const started = Date.now();
    let done = false;
    const sock = dgram.createSocket('udp4');
    const finish = (val) => { if (done) return; done = true; clearTimeout(t); try { sock.close(); } catch (_) {} resolve(val); };
    const t = setTimeout(() => finish(null), timeoutMs);

    const pkt = Buffer.alloc(33);
    pkt[0] = 0x01;
    pkt.writeBigInt64BE(BigInt(Date.now()), 1);
    Buffer.from('00ffff00fefefefefdfdfdfd12345678', 'hex').copy(pkt, 9);
    pkt.writeBigInt64BE(BigInt(2), 25);

    sock.on('message', (msg) => {
      if (msg.length < 35 || msg[0] !== 0x1c) return finish(null);
      const strLen = msg.readUInt16BE(33);
      const pong = msg.slice(35, 35 + strLen).toString('utf8');
      const parts = pong.split(';');
      if (parts[0] !== 'MCPE' && parts[0] !== 'MCEE') return finish(null);
      const online = parseInt(parts[4], 10);
      const max = parseInt(parts[5], 10);
      finish({
        online: true,
        playersOnline: Number.isFinite(online) ? online : null,
        playersMax: Number.isFinite(max) ? max : null,
        version: parts[3] || null,
        motd: stripMotd(parts[1] || parts[7] || ''),
        gamemode: parts[8] || null,
        latencyMs: Date.now() - started,
        source: 'raknet',
      });
    });
    sock.on('error', () => finish(null));
    sock.send(pkt, port, host, (err) => { if (err) finish(null); });
  });
}

async function fetchMcSrvStat(url) {
  const r = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'MangoSMP-Store/1.0' }, signal: AbortSignal.timeout(3500) });
  if (!r.ok) return null;
  return r.json();
}

async function checkJava(host, port) {
  const checkedAt = Date.now();
  const base = { host, port, online: false, playersOnline: null, playersMax: null, version: null, motd: null, latencyMs: null, checkedAt, source: 'unavailable' };
  const target = port && port !== 25565 ? `${host}:${port}` : host;
  try {
    const j = await fetchMcSrvStat(`https://api.mcsrvstat.us/3/${encodeURIComponent(target)}`);
    if (j && typeof j.online === 'boolean') {
      return {
        ...base,
        online: j.online,
        playersOnline: j.online && j.players ? j.players.online : null,
        playersMax: j.online && j.players ? j.players.max : null,
        version: j.version || null,
        motd: j.motd ? stripMotd(j.motd.clean || j.motd.raw) : null,
        source: 'mcsrvstat',
      };
    }
  } catch (_) { /* fallback to direct SLP */ }

  const slp = await pingJavaSlp(host, port || 25565);
  if (slp) return { ...base, ...slp };
  return base;
}

async function checkBedrock(host, port) {
  const checkedAt = Date.now();
  const base = { host, port, online: false, playersOnline: null, playersMax: null, version: null, motd: null, gamemode: null, latencyMs: null, checkedAt, source: 'unavailable' };
  const target = port && port !== 19132 ? `${host}:${port}` : host;
  try {
    const j = await fetchMcSrvStat(`https://api.mcsrvstat.us/bedrock/3/${encodeURIComponent(target)}`);
    if (j && typeof j.online === 'boolean') {
      return {
        ...base,
        online: j.online,
        playersOnline: j.online && j.players ? j.players.online : null,
        playersMax: j.online && j.players ? j.players.max : null,
        version: j.version || null,
        motd: j.motd ? stripMotd(j.motd.clean || j.motd.raw) : null,
        gamemode: j.gamemode || null,
        source: 'mcsrvstat',
      };
    }
  } catch (_) { /* fallback to RakNet */ }

  const rak = await pingBedrockRaknet(host, port || 19132);
  if (rak) return { ...base, ...rak };
  return base;
}

async function getServerStatus({ force = false } = {}) {
  const g = (k, d = '') => S.getSetting(k, d);
  const editions = g('server_editions', 'both');
  const javaHost = g('mc_host', '');
  const javaPort = parseInt(g('mc_port'), 10) || 25565;
  const bedrockHost = g('bedrock_host', '') || javaHost;
  const bedrockPort = parseInt(g('bedrock_port'), 10) || 19132;
  const srv = db.get('SELECT status, last_seen_at FROM server WHERE id = 1');
  const pluginConnected = !!(srv && srv.status === 'ACTIVE');
  const pluginOnline = !!(pluginConnected && srv.last_seen_at && Date.now() - srv.last_seen_at < 12 * 60 * 1000);

  if (!javaHost && !bedrockHost) {
    return {
      configured: false,
      editions,
      pluginConnected,
      pluginOnline,
      java: null,
      bedrock: null,
      totalOnline: null,
      checkedAt: Date.now(),
    };
  }

  const key = `${editions}|${javaHost}:${javaPort}|${bedrockHost}:${bedrockPort}`;
  const hit = cache.get(key);
  if (!force && hit && Date.now() - hit.checkedAt < CACHE_TTL) {
    return { ...hit.data, pluginConnected, pluginOnline };
  }

  const wantJava = (editions === 'both' || editions === 'java') && !!javaHost;
  const wantBedrock = (editions === 'both' || editions === 'bedrock') && !!bedrockHost;

  const [java, bedrock] = await Promise.all([
    wantJava ? checkJava(javaHost, javaPort) : Promise.resolve(null),
    wantBedrock ? checkBedrock(bedrockHost, bedrockPort) : Promise.resolve(null),
  ]);

  let totalOnline = null;
  if (java && java.online && Number.isFinite(java.playersOnline)) totalOnline = java.playersOnline;
  else if (bedrock && bedrock.online && Number.isFinite(bedrock.playersOnline)) totalOnline = bedrock.playersOnline;

  const data = {
    configured: true,
    editions,
    java,
    bedrock,
    totalOnline,
    checkedAt: Date.now(),
  };
  cache.set(key, { checkedAt: data.checkedAt, data });
  return { ...data, pluginConnected, pluginOnline };
}

function clearCache() { cache.clear(); }

module.exports = { getServerStatus, clearCache };
