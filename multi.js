// Playing together: the room's panel, and what shows over the game while in one. What happens is decided by the emulator's
// multiplayer modules, the same as in BlueOrb for PC; this draws it and says what the player chose.
import * as net from './net.js';

const $ = (id) => document.getElementById(id);
const WHY = {
  board: 'Le service de mise en relation ne répond pas. Réessayez, ou invitez le joueur par un lien.',
  words: "Cette invitation est incomplète. Copiez le lien en entier.",
  nobody: "Personne ne répond dans ce salon. Vérifiez le code, et que l'hôte a toujours son salon ouvert.",
  full: 'Ce salon est complet.',
  blocked: "Vos deux connexions ne laissent pas passer de liaison directe. C'est fréquent avec un partage 4G/5G, un réseau d'école ou d'entreprise. Essayez une autre connexion, ou changez d'hôte.",
};
// what the room answers, as BlueOrb for PC says it
const REFUSED = [
  [/another version/, 'Ce salon utilise une autre version de BlueOrb. Mettez les deux à jour (ici : rechargez la page).'],
  [/is full/, WHY.full],
  [/has that nickname/, 'Quelqu\'un porte déjà ce pseudo dans le salon. Changez le vôtre.'],
  [/did not answer|answered something/, WHY.nobody],
  [/is gone/, 'La liaison avec le salon est coupée.'],
];
// messages the shared modules still have in English
const WORDS = [
  [/^No teammate connected.*/, "Aucun joueur dont la position est connue pour l'instant."],
  [/^Teleport could not start.*/, 'Téléportation impossible maintenant : le jeu est occupé.'],
  [/^Teleport failed: (.*)/, 'Téléportation ratée : $1'],
  [/^Teleported to Zone.*/, 'Vous y êtes !'],
  [/^Teleporting to (.*) \(Zone.*/, 'Téléportation vers $1…'],
  [/^Tutorial lock active.*/, "Choisissez d'abord votre premier Pokémon."],
  [/^Waiting for teammate telemetry.*/, "La position de ce joueur n'est pas encore connue."],
  [/^(.*) is not in Hoenn overworld yet.*/, "$1 n'est pas encore sur la carte."],
  [/^Chef moved to Zone.*/, 'Le chef a changé de lieu : vous le rejoignez…'],
  [/^Chef entered a.*/, 'Le chef entre en combat !'],
  [/ \(F4\)\.$/, '.'],
];
const french = (text) => WORDS.reduce((said, [from, to]) => said.replace(from, to), text);

function made(tag, text, ...children) {
  const element = document.createElement(tag);
  if (tag === 'button') element.type = 'button';
  element.textContent = text;
  element.append(...children);
  return element;
}
const button = (label, act, main = false) => {
  const it = made('button', label);
  it.className = main ? 'go' : 'quiet';
  it.onclick = act;
  return it;
};

export class Multi {
  // `tell(message, transfer)` talks to the emulator, `changed(on)` says when a room starts and ends
  constructor({ settings, keep, tell, changed }) {
    Object.assign(this, { settings, keep, tell, changed });
    this.room = null; // { code, host, peers, net }
    this.state = null;
    this.shown = {};
    this.most = 2;
    this.over = document.createElement('div');
    this.over.id = 'over';
    this.tags = made('div', '');
    this.tags.id = 'tags';
    this.cards = made('div', '');
    this.cards.id = 'cards';
    this.cards.setAttribute('role', 'status');
    this.over.append(this.tags, this.cards);
    $('nick').value = settings.nick;
    $('nick').oninput = () => { settings.nick = this.nick(); keep(); };
    $('room-open').onclick = () => this.open();
    $('room-join').onclick = () => this.join($('room-code').value);
    $('room-code').onkeydown = (event) => { if (event.key === 'Enter') { event.preventDefault(); this.join($('room-code').value); } };
    $('room-leave').onclick = () => this.leave();
    $('room-link').onclick = () => this.share($('room-link'), this.link(`salon=${this.room.code}`));
    $('invite').onclick = () => this.invite();
    $('invite-answer').oninput = () => this.answered();
    $('answer-copy').onclick = () => this.share($('answer-copy'), $('answer-text').value);
    $('answer-stop').onclick = () => this.taken?.close();
    $('room-mode').onchange = () => { settings.together = $('room-mode').checked; keep(); this.act(`mode ${+settings.together}`); };
    $('room-follow').onchange = () => { settings.follow = $('room-follow').checked; keep(); this.act(`follow ${+settings.follow}`); };
    $('trade').addEventListener('cancel', (event) => { event.preventDefault(); this.act('stop-trade'); });
    addEventListener('pagehide', () => this.leave(true));
    this.read();
    addEventListener('hashchange', () => { if (this.read() && !$('play').hidden && !this.room && !this.busy) { this.invited = false; $('multi').click(); } });
    this.draw();
  }

  // the room named in the page's address
  read() {
    const code = net.RELAY && net.readCode(location.hash), invitation = net.invited(location.hash);
    if (code) $('room-code').value = net.showCode(code);
    if (invitation) $('room-code').value = `${location.href.split('#')[0]}#${invitation}`;
    this.invited = !!(code || invitation);
    $('invited').hidden = !this.invited;
    return this.invited;
  }
  link(what) { return `${location.href.split('#')[0]}#${what}`; }

  nick() { return $('nick').value.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').trim().slice(0, 16); }
  get on() { return !!this.room; }
  act(text) { this.tell({ kind: 'act', text }); }

  say(text) {
    $('room-problem').textContent = text || '';
    $('room-problem').hidden = !text;
  }

  // the game runs: its screens can be drawn over
  started() {
    $('upper').append(this.over);
    if (this.invited) { this.invited = false; $('invited').hidden = true; $('multi').click(); }
  }

  events() {
    return {
      joined: (peer) => { this.room?.peers.set(peer.id, peer); this.tell({ kind: 'link', id: peer.id, on: 1 }); },
      bytes: (peer, data) => this.tell({ kind: 'bytes', id: peer.id, data }, [data]),
      gone: (peer) => { if (this.room?.peers.delete(peer.id)) this.tell({ kind: 'link', id: peer.id, on: 0 }); },
    };
  }

  ready() {
    const nick = this.nick();
    if (nick) return nick;
    this.say("Choisissez d'abord un pseudo.");
    $('nick').focus();
    return '';
  }

  async open() {
    const nick = this.ready();
    if (!nick || this.busy) return;
    await this.attempt('Ouverture du salon…', async () => {
      const host = new net.Host(this.most, this.events()), room = { code: '', host: true, peers: new Map(), net: host };
      if (net.RELAY) {
        const code = net.newCode();
        try { await host.listen(code); room.code = code; } catch { this.say(WHY.board); }
      }
      this.enter(room);
      this.tell({ kind: 'room', what: 'open', nick, most: this.most });
    });
  }

  async join(text) {
    const nick = this.ready(), code = net.RELAY && net.readCode(text), invitation = net.invited(text);
    if (!nick || this.busy) return;
    if (!code && !invitation) { this.say(net.RELAY ? 'Collez le code du salon ou le lien reçu.' : "Collez le lien d'invitation reçu, en entier."); return; }
    await this.attempt('Connexion au salon…', async () => {
      const early = [];
      let room = null;
      const events = this.events();
      // what comes before the emulator knows the room waits for it
      const heard = { ...events, bytes: (p, data) => (room ? events.bytes(p, data) : early.push(data)) };
      let peer;
      if (invitation) {
        this.taken = await net.accept(invitation, heard);
        $('answer-text').value = this.taken.answer;
        $('answer').hidden = false;
        $('room-busy').textContent = "En attente de l'hôte…";
        try { peer = await this.taken.open; } finally { $('answer').hidden = true; this.taken = null; }
      } else peer = await net.join(code, heard);
      room = { code: code || '', host: false, peers: new Map([[0, peer]]), net: { close: () => peer.close() } };
      this.enter(room);
      this.tell({ kind: 'room', what: 'join', nick });
      // an invitation works once
      if (invitation) { $('room-code').value = ''; history.replaceState(null, '', location.pathname + location.search); this.invited = false; $('invited').hidden = true; }
      for (const data of early) events.bytes(peer, data);
    });
  }

  // one player invited by hand: a link for them, their answer pasted here
  async invite() {
    const { room } = this;
    this.say('');
    $('invite').disabled = true;
    try {
      const link = this.link(await room.net.invite());
      if (this.room !== room) return;
      $('invite-link').value = link;
      $('invite-answer').value = '';
      $('inviting').hidden = false;
      $('invite-copy').onclick = () => this.share($('invite-copy'), link);
    } catch (error) { console.warn('salon', error); this.say(WHY.blocked); }
    $('invite').disabled = false;
  }
  async answered() {
    const { room } = this, text = $('invite-answer').value;
    if (text.length < 100) return;
    this.say('');
    try {
      if (await room.net.answered(text)) { $('inviting').hidden = true; return; }
      this.say("Ce n'est pas la réponse à cette invitation. Copiez-la en entier, ou refaites une invitation.");
    } catch { if (this.room === room) this.say(WHY.blocked); }
  }

  async attempt(text, work) {
    this.busy = true;
    this.say('');
    $('room-busy').textContent = text;
    this.draw();
    try { await work(); } catch (error) {
      console.warn('salon', error);
      this.say(WHY[error.message] || WHY.blocked);
    }
    this.busy = false;
    this.draw();
  }

  enter(room) {
    this.room = room;
    this.act(`mode ${+(this.settings.together !== false)}`);
    this.act(`follow ${+!!this.settings.follow}`);
    this.changed(true);
    clearInterval(this.clock);
    this.clock = setInterval(async () => { for (const peer of room.peers.values()) peer.time = await peer.delay().catch(() => null); }, 2000);
    this.draw();
  }

  leave(silent = false) {
    if (!this.room) return;
    const { net: held } = this.room;
    this.room = null;
    clearInterval(this.clock);
    held.close();
    this.state = null;
    if (!silent) this.tell({ kind: 'room', what: 'leave' });
    this.changed(false);
    this.draw();
    this.overlay();
  }

  async share(from, text) {
    if (navigator.share && matchMedia('(pointer: coarse)').matches) { navigator.share({ text }).catch(() => {}); return; }
    const label = from.dataset.label ??= from.textContent;
    try { await navigator.clipboard.writeText(text); from.textContent = 'Copié'; } catch { prompt('À copier :', text); }
    setTimeout(() => { from.textContent = label; }, 2000);
  }

  // what the emulator says
  hear(data) {
    if (data.kind === 'bytes') this.room?.peers.get(data.id)?.send(data.data);
    // the room turned them away, what it said last still goes out
    else if (data.kind === 'unlink') this.room?.peers.get(data.id)?.close(1500);
    else if (data.kind === 'room-over') {
      const said = REFUSED.find(([sign]) => sign.test(data.why));
      this.leave();
      this.say(said ? said[1] : data.why);
      if (!$('together').open && !document.querySelector('dialog[open]')) $('multi').click();
    } else if (data.kind === 'together') { this.state = data.state; if (this.room) { this.draw(); this.overlay(); } }
  }

  // draws a part of the page only when what it shows changed
  part(name, seen, draw) {
    const now = JSON.stringify(seen);
    if (this.shown[name] === now) return;
    this.shown[name] = now;
    draw();
  }

  draw() {
    const { room, state } = this;
    $('room-out').hidden = !!room || !!this.busy;
    $('room-in').hidden = !room || !!this.busy;
    $('room-busy').hidden = !this.busy;
    $('nick').disabled = !!room || !!this.busy;
    $('multi').setAttribute('aria-pressed', !!room);
    $('multi').textContent = room && state?.members ? `Multi (${state.members.length})` : 'Multi';
    if (!room) { this.shown = {}; $('inviting').hidden = true; return; }
    $('room-short').hidden = !room.code;
    $('room-name').textContent = net.showCode(room.code);
    $('invite-part').hidden = !room.host;
    if (!room.host) $('inviting').hidden = true;
    $('room-mode').checked = state ? state.mode : this.settings.together !== false;
    $('room-follow').checked = state ? state.follow : !!this.settings.follow;
    const members = state?.members || [];
    const leads = members.some((m) => m.me && m.leader);
    const time = !room.host && room.peers.get(0)?.time?.ms;
    this.part('members', [members, state?.asked, state?.ally, time], () => {
      $('members').replaceChildren(...members.map((m) => {
        const where = m.battle ? 'en combat' : m.scene ? 'dans une scène' : !m.map ? 'pas encore sur la carte' : m.here ? 'au même endroit' : 'ailleurs';
        const about = m.me ? 'vous' : [m.game.replace('Pokémon ', ''), where, m.coop === false ? 'coop coupée' : ''].filter(Boolean).join(', ');
        const name = made('span', m.nick + (m.leader ? ' ★' : ''), made('small', about));
        name.className = 'name';
        if (m.leader) name.title = 'Chef du salon';
        const item = made('li', '', name);
        if (!m.me) {
          const go = button('Rejoindre', () => { this.act(`goto ${m.mac}`); $('together').close(); });
          go.disabled = !!m.far;
          go.title = m.far || 'Se téléporter à côté';
          item.append(go, button('Combat', () => this.act(`battle ${m.mac}`)), button('Échange', () => this.act(`trade ${m.mac}`)));
          if (leads) item.append(button('Nommer chef', () => this.act(`lead ${m.mac}`)));
          if (m.far && m.map) item.append(made('small', `Téléportation : ${m.far}`));
        }
        return item;
      }));
      if (members.length < 2) $('members').append(made('li', 'En attente d\'un autre joueur.'));
      if (time) $('members').append(made('li', `Aller-retour : ${time} ms`));
      if (state?.asked) $('members').append(made('li', `Demande de ${state.asked.what} envoyée à ${state.asked.nick}…`, button('Annuler', () => this.act('cancel'))));
      if (state?.ally) $('members').append(made('li', `Allié temporaire : ${state.ally}`, button("Retirer l'allié", () => this.act('restore'))));
    });
    this.trade(state?.trade);
  }

  overlay() {
    const { state } = this;
    const labels = state?.labels || [];
    while (this.tags.children.length > labels.length) this.tags.lastChild.remove();
    labels.forEach(([x, y, nick, leader], i) => {
      const tag = this.tags.children[i] || this.tags.appendChild(document.createElement('span'));
      const text = nick + (leader ? ' ★' : '');
      if (tag.textContent !== text) tag.textContent = text;
      tag.style.left = `${x * 100}%`;
      tag.style.top = `${y * 100}%`;
    });
    this.part('cards', state && [state.card, state.asks, state.banner, state.waiting, state.paused], () => {
      const cards = [], card = (text, ...buttons) => { const it = made('div', '', made('span', text), ...buttons); cards.push(it); };
      if (state) {
        const { card: battle } = state;
        if (battle?.join) card(`${battle.join} est en combat${battle.unique ? ' (Pokémon unique)' : ''}`, button(`Rejoindre (${battle.left} s)`, () => this.act('join 1'), true), button('Ignorer', () => this.act('join 0')));
        else if (battle?.wait) card(`En attente d'un allié… ${battle.wait} s`);
        else if (battle?.note) card(battle.note);
        for (const ask of state.asks) card(`${ask.nick} vous propose un ${ask.what} !`, button('Accepter', () => this.act(`accept ${ask.from} ${ask.id}`), true), button('Refuser', () => this.act(`refuse ${ask.from} ${ask.id}`)));
        if (state.waiting.length) card(`${state.waiting.join(', ')} : scène en cours…`);
        else if (state.paused) card('Scène en cours : téléportation en pause');
        else if (state.banner && !battle?.note) card(french(state.banner));
      }
      // a button about to be pressed is not taken away under the finger
      const same = cards.length === this.cards.children.length && cards.every((it, i) => it.children.length === this.cards.children[i].children.length);
      if (!same) { this.cards.replaceChildren(...cards); return; }
      cards.forEach((it, i) => [...it.children].forEach((child, k) => { const old = this.cards.children[i].children[k]; if (old.textContent !== child.textContent) old.textContent = child.textContent; old.onclick = child.onclick; }));
    });
  }

  trade(trade) {
    if (!trade) { if ($('trade').open) $('trade').close(); return; }
    this.part('trade', trade, () => {
      $('trade-with').textContent = `Échange avec ${trade.with}`;
      $('trade-mine').replaceChildren(...trade.party.map(([slot, label]) => {
        const it = button(label, () => this.act(`offer ${slot}`));
        it.setAttribute('aria-pressed', trade.mine === slot);
        it.disabled = trade.done;
        return it;
      }));
      $('trade-theirs').replaceChildren(made('p', trade.theirs ? trade.theirs[0] : 'En attente de son choix…'), made('small', trade.theirs ? trade.theirs[1] : ''), made('p', trade.sure ? 'Confirmé' : ''));
      $('trade-status').textContent = trade.status + (trade.done || trade.free ? '' : ' Soyez libre sur la carte pour échanger.');
      $('trade-yes').disabled = trade.done || trade.confirmed || trade.mine === null || !trade.theirs;
      $('trade-yes').onclick = () => this.act('confirm');
      $('trade-no').textContent = trade.done ? 'Fermer' : 'Annuler';
      $('trade-no').onclick = () => this.act('stop-trade');
    });
    if (!$('trade').open) { if ($('together').open) $('together').close(); $('trade').showModal(); }
  }
}
