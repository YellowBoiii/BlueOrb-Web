// Finding the other players and talking to them directly, without a server of ours.
// What two browsers must tell each other to connect goes one of two ways: by hand, in a link and an answer the players send
// each other, or thru a public service that relays it, encrypted with a key made from the room's code. After that everything
// goes from one browser to the other.

// The service for rooms with a short code, one that speaks the protocol of PeerServer, like wss://0.peerjs.com/peerjs?key=peerjs
// '' for none: the players then connect by hand.
const SERVICE = '';
export const RELAY = SERVICE;
const HELPERS = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
const LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // none that look alike
const CODE = 16; // 80 bits
const PART = 16000, BEHIND = 4 << 20, LARGEST = 256 * 1024;

export function newCode() {
  return Array.from(crypto.getRandomValues(new Uint8Array(CODE)), (byte) => LETTERS[byte & 31]).join('');
}
export const showCode = (code) => code.replace(/(.{4})(?=.)/g, '$1-');
// the code in what the player typed or pasted, a link too, '' when there is none
export function readCode(text) {
  const link = /salon=([^&\s]+)/i.exec(text);
  const code = (link ? link[1] : text).toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  return code.length === CODE && [...code].every((letter) => LETTERS.includes(letter)) ? code : '';
}

const to64 = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const from64 = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const random = (size) => [...crypto.getRandomValues(new Uint8Array(size))].map((b) => b.toString(16).padStart(2, '0')).join('');
const digest = async (text) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));

// A connection to the service, where everyone has a name. What it relays is sealed, it only sees that two names talk.
class Board {
  // `name`: null for one nobody knows. Fails with 'board' or 'taken'
  static async open(code, name, hear) {
    const board = new Board();
    board.key = await crypto.subtle.importKey('raw', await digest(`blueorb key ${code}`), 'AES-GCM', false, ['encrypt', 'decrypt']);
    board.name = name || random(12);
    board.token = random(12);
    board.hear = hear;
    await board.connect();
    return board;
  }
  connect() {
    return new Promise((done, fail) => {
      const socket = new WebSocket(`${RELAY}&id=${this.name}&token=${this.token}&version=1.5.5`);
      this.socket = socket;
      const late = setTimeout(() => { fail(new Error('board')); socket.close(); }, 10000);
      const beat = setInterval(() => socket.readyState === 1 && socket.send('{"type":"HEARTBEAT"}'), 5000);
      socket.onmessage = async ({ data }) => {
        let said;
        try { said = JSON.parse(data); } catch { return; }
        if (said.type === 'OPEN') { clearTimeout(late); this.ready = true; done(); }
        else if (said.type === 'ID-TAKEN') fail(new Error('taken'));
        else if (said.type === 'ERROR') fail(new Error('board'));
        else if ((said.type === 'OFFER' || said.type === 'ANSWER') && typeof said.payload?.sealed === 'string' && said.payload.sealed.length < 8192) {
          try {
            const raw = from64(said.payload.sealed);
            const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.subarray(0, 12) }, this.key, raw.subarray(12));
            this.hear(JSON.parse(new TextDecoder().decode(plain)), String(said.src));
          } catch { /* not from someone who has the code */ }
        }
      };
      socket.onclose = () => {
        clearTimeout(late);
        clearInterval(beat);
        fail(new Error('board'));
        // a room stays open while the service is away
        if (this.ready && !this.closed) this.again = setTimeout(() => this.connect().catch(() => {}), 5000);
      };
    });
  }
  async post(to, message) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, this.key, new TextEncoder().encode(JSON.stringify(message))));
    const raw = new Uint8Array(12 + sealed.length);
    raw.set(iv);
    raw.set(sealed, 12);
    if (this.socket.readyState !== 1) throw new Error('board');
    this.socket.send(JSON.stringify({ type: message.t === 'offer' ? 'OFFER' : 'ANSWER', dst: to, payload: { sealed: to64(raw) } }));
  }
  close() { this.closed = true; clearTimeout(this.again); this.socket.close(); }
}
const hostName = async (code) => `blueorb-${[...(await digest(`blueorb topic ${code}`)).subarray(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;

// The few words of a session description that matter. The rest is the same for everyone and is not taken from others.
function shorten(sdp) {
  const one = (name) => new RegExp(`^a=${name}:(.*)$`, 'm').exec(sdp)?.[1].trim() || '';
  const ways = [...sdp.matchAll(/^a=candidate:\S+ 1 udp (\d+) (\S+) (\d+) typ (host|srflx)/gim)].map((m) => [Number(m[1]), m[2], Number(m[3]), m[4]]);
  ways.sort((a, b) => (a[3] === 'srflx' ? 0 : 1) - (b[3] === 'srflx' ? 0 : 1) || b[0] - a[0]);
  return { u: one('ice-ufrag'), p: one('ice-pwd'), f: one('fingerprint').replace(/^sha-256 /i, '').replace(/:/g, '').toLowerCase(), c: ways.slice(0, 10) };
}
function lengthen(words, setup) {
  const { u, p, f, c } = words;
  const good = /^[\w+/]{4,64}$/.test(u) && /^[\w+/]{22,128}$/.test(p) && /^[0-9a-f]{64}$/.test(f) && Array.isArray(c) && c.length <= 12;
  if (!good) throw new Error('words');
  const ways = c.map(([priority, address, port, kind], i) => {
    if (!Number.isInteger(priority) || priority < 0 || priority >= 2 ** 32 || !Number.isInteger(port) || port < 1 || port > 65535 || !/^[0-9A-Za-z.:-]{2,64}$/.test(address) || !/^(host|srflx)$/.test(kind)) throw new Error('words');
    return `a=candidate:${i + 1} 1 udp ${priority} ${address} ${port} typ ${kind}${kind === 'srflx' ? ' raddr 0.0.0.0 rport 0' : ''}`;
  });
  return ['v=0', 'o=- 1 1 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0', 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0', 'a=mid:0',
    `a=ice-ufrag:${u}`, `a=ice-pwd:${p}`, `a=fingerprint:sha-256 ${f.toUpperCase().match(/../g).join(':')}`, `a=setup:${setup}`, 'a=sctp-port:5000', 'a=max-message-size:262144', ...ways, ''].join('\r\n');
}

// all the ways to reach us, or those found in time
const gathered = (link) => new Promise((done) => {
  const check = () => link.iceGatheringState === 'complete' && done();
  link.addEventListener('icegatheringstatechange', check);
  setTimeout(done, 3000);
  check();
});

// One other player: `open`, `bytes` and `gone` tell the room about them.
class Peer {
  constructor(events) {
    this.link = new RTCPeerConnection({ iceServers: HELPERS });
    this.events = events;
    this.over = false;
    this.link.onconnectionstatechange = () => {
      const state = this.link.connectionState;
      clearTimeout(this.doubt);
      // by hand, the other side may answer long after the first tries
      if (state === 'closed' || (state === 'failed' && (this.opened || !this.patient))) this.close();
      else if (state === 'disconnected') this.doubt = setTimeout(() => this.close(), 10000);
    };
  }
  carry(channel) {
    this.channel = channel;
    channel.binaryType = 'arraybuffer';
    channel.onopen = () => { clearTimeout(this.late); this.opened = true; this.events.open(this); };
    channel.onclose = () => this.close();
    channel.onmessage = ({ data }) => {
      if (!(data instanceof ArrayBuffer) || data.byteLength > LARGEST) { this.close(); return; }
      this.events.bytes(this, data);
    };
  }
  send(data) {
    if (this.over || this.channel?.readyState !== 'open') return;
    // someone who takes nothing any more is gone
    if (this.channel.bufferedAmount > BEHIND) { this.close(); return; }
    for (let at = 0; at < data.byteLength; at += PART) this.channel.send(data.slice(at, at + PART));
  }
  // round trip in milliseconds, and how the two are connected
  async delay() {
    const stats = await this.link.getStats();
    for (const pair of stats.values()) {
      if (pair.type === 'candidate-pair' && pair.nominated && pair.state === 'succeeded') return { ms: Math.round((pair.currentRoundTripTime || 0) * 1000), way: stats.get(pair.localCandidateId)?.candidateType };
    }
    return null;
  }
  close(after = 0) {
    if (this.over) return;
    this.over = true;
    clearTimeout(this.doubt);
    clearTimeout(this.late);
    setTimeout(() => this.link.close(), after);
    this.events.gone(this);
  }
}

const LONG = 15 * 60000; // what is sent by hand waits this long

// what goes by hand, in a link or a message
const pack = (kind, words) => kind + to64(new TextEncoder().encode(JSON.stringify([words.u, words.p, words.f, words.c])));
function unpack(kind, text) {
  const found = new RegExp(`${kind}([\\w-]{100,4000})`).exec(text.replace(/\s/g, ''));
  if (!found) return null;
  try {
    const [u, p, f, c] = JSON.parse(new TextDecoder().decode(from64(found[1])));
    return { u, p, f, c };
  } catch { return null; }
}
const INVITE = 'BOi1', ANSWER = 'BOr1';
export const invited = (text) => (unpack(INVITE, text) ? new RegExp(`${INVITE}[\\w-]+`).exec(text.replace(/\s/g, ''))[0] : '');

// The room held here. `events`: joined(peer), bytes(peer, data), gone(peer).
export class Host {
  constructor(most, events) {
    this.most = most;
    this.peers = new Set();
    this.events = events;
    this.next = 1;
  }
  peer(wait) {
    const { events } = this;
    const peer = new Peer({ open: events.joined, bytes: events.bytes, gone: (p) => { this.peers.delete(p); if (p.opened) events.gone(p); } });
    peer.id = this.next++;
    this.peers.add(peer);
    peer.late = setTimeout(() => peer.close(), wait);
    return peer;
  }
  get full() { return [...this.peers].filter((peer) => peer.opened).length >= this.most - 1; }

  // an invitation for one player, who sends an answer back
  async invite() {
    this.waiting?.close();
    const peer = this.waiting = this.peer(LONG);
    peer.patient = true;
    peer.carry(peer.link.createDataChannel('blueorb', { ordered: true }));
    await peer.link.setLocalDescription();
    await gathered(peer.link);
    return pack(INVITE, shorten(peer.link.localDescription.sdp));
  }
  // false when it is not an answer to the last invitation
  async answered(text) {
    const words = unpack(ANSWER, text), peer = this.waiting;
    if (!words || !peer || peer.over || peer.link.signalingState !== 'have-local-offer') return false;
    try { await peer.link.setRemoteDescription({ type: 'answer', sdp: lengthen(words, 'active') }); } catch { return false; }
    clearTimeout(peer.late);
    peer.late = setTimeout(() => peer.close(), 40000);
    this.waiting = null;
    return new Promise((done, fail) => {
      const { open, gone } = peer.events;
      peer.events.open = (p) => { open(p); done(true); };
      peer.events.gone = (p) => { gone(p); fail(new Error('blocked')); };
    });
  }

  // lets in those who have the code
  async listen(code) {
    const asked = new Map(), recent = [];
    this.board = await Board.open(code, await hostName(code), async (message, from) => {
      if (message.t !== 'offer' || !/^[0-9a-f]{24}$/.test(from)) return;
      const board = this.board, before = asked.get(from);
      if (before) { if (before.answer) board.post(from, before.answer).catch(() => {}); return; }
      const now = Date.now();
      while (recent.length && recent[0] < now - 60000) recent.shift();
      if (recent.length >= 20) return;
      recent.push(now);
      if (this.full) { board.post(from, { t: 'full' }).catch(() => {}); return; }
      const peer = this.peer(30000);
      asked.set(from, peer);
      try {
        peer.link.ondatachannel = ({ channel }) => { if (!peer.channel) peer.carry(channel); };
        await peer.link.setRemoteDescription({ type: 'offer', sdp: lengthen(message, 'actpass') });
        await peer.link.setLocalDescription();
        await gathered(peer.link);
        peer.answer = { t: 'answer', ...shorten(peer.link.localDescription.sdp) };
        await board.post(from, peer.answer);
      } catch (error) { console.warn('salon', error); peer.close(); }
    });
  }
  close() { this.board?.close(); for (const peer of [...this.peers]) peer.close(); }
}

// the way of a guest to a room held elsewhere: `open` is done once connected
function guest(events) {
  let done, fail;
  const open = new Promise((...both) => { [done, fail] = both; });
  open.catch(() => {});
  const peer = new Peer({ open: () => done(peer), bytes: events.bytes, gone: (p) => { fail(new Error('blocked')); if (p.opened) events.gone(p); } });
  peer.id = 0;
  return { peer, open };
}

// Takes an invitation: the answer to send back, and `open`, done once the host has it.
export async function accept(invitation, events) {
  const words = unpack(INVITE, invitation);
  if (!words) throw new Error('words');
  const { peer, open } = guest(events);
  peer.patient = true;
  peer.late = setTimeout(() => peer.close(), LONG);
  try {
    peer.link.ondatachannel = ({ channel }) => { if (!peer.channel) peer.carry(channel); };
    await peer.link.setRemoteDescription({ type: 'offer', sdp: lengthen(words, 'actpass') });
    await peer.link.setLocalDescription();
    await gathered(peer.link);
    // A browser gives up after 20 seconds, and a home router only lets the host in while we keep calling them. Their addresses
    // are named again so it calls again, each time a little different or it takes them for known.
    let round = 0;
    peer.calls = setInterval(() => {
      if (peer.over || peer.opened) { clearInterval(peer.calls); return; }
      round++;
      words.c.forEach(([priority, address, port, kind], i) => {
        const candidate = `candidate:${round * 100 + i} 1 udp ${Math.max(1, priority - round)} ${address} ${port} typ ${kind}${kind === 'srflx' ? ' raddr 0.0.0.0 rport 0' : ''}`;
        peer.link.addIceCandidate({ candidate, sdpMid: '0', sdpMLineIndex: 0 }).catch(() => {});
      });
    }, 12000);
    return { answer: pack(ANSWER, shorten(peer.link.localDescription.sdp)), open, close: () => peer.close() };
  } catch (error) { peer.close(); throw error; }
}

// Joins the room with this code. Fails with 'board', 'nobody', 'full' or 'blocked'.
export async function join(code, events) {
  let answered;
  const answer = new Promise((done) => { answered = done; });
  const to = await hostName(code);
  const board = await Board.open(code, null, (message, from) => { if (from === to && (message.t === 'answer' || message.t === 'full')) answered(message); });
  const { peer, open } = guest(events);
  const wait = (ms, why) => new Promise((_, fail) => setTimeout(() => fail(new Error(why)), ms));
  try {
    peer.carry(peer.link.createDataChannel('blueorb', { ordered: true }));
    await peer.link.setLocalDescription();
    await gathered(peer.link);
    const offer = { t: 'offer', ...shorten(peer.link.localDescription.sdp) };
    await board.post(to, offer);
    const words = await Promise.race([answer, wait(15000, 'nobody')]);
    if (words.t === 'full') throw new Error('full');
    await peer.link.setRemoteDescription({ type: 'answer', sdp: lengthen(words, 'active') });
    return await Promise.race([open, wait(25000, 'blocked')]);
  } catch (error) {
    peer.close();
    throw error;
  } finally {
    board.close();
  }
}
