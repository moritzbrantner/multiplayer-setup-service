import { encodeQr } from "./qr-code.js";
import { PeerSession } from "./session.js";

type Edge = (action: string, down: boolean) => void;
export type Button = { action: string; label: string };
const heartbeat = 150;
const maxSilence = 750;

// Only indices into the host's own layout cross the wire. The connection owns the seat.
export function controllerInput(actions: readonly string[], edge: Edge) {
  let seq = 0;
  let last = 0;
  let held = new Set<number>();

  function update(next: Set<number>) {
    for (const index of held) {
      if (!next.has(index)) { edge(actions[index]!, false); }
    }
    for (const index of next) {
      if (!held.has(index)) { edge(actions[index]!, true); }
    }
    held = next;
  }

  return {
    accept(message: unknown, now: number) {
      if (!message || typeof message !== "object" || !("type" in message) || message.type !== "pad/1"
        || !("seq" in message) || typeof message.seq !== "number" || !Number.isSafeInteger(message.seq)
        || message.seq <= seq || !("held" in message) || !Array.isArray(message.held)
        || message.held.length > actions.length
        || !message.held.every(i => Number.isInteger(i) && i >= 0 && i < actions.length)) { return false; }
      const next = new Set<number>(message.held);
      if (next.size !== message.held.length) { return false; }
      last = now;
      seq = message.seq;
      update(next);
      return true;
    },
    expire(now: number) {
      if (held.size && now - last >= maxSilence) { update(new Set()); }
    },
    release() { update(new Set()); },
  };
}

export function controllerEndpoint() {
  if (location.protocol === "https:") { return "https://moenarch.com"; }
  const local = new URL(location.origin);
  local.port = "8787";
  return local.origin;
}

export function controllerInvite(page: string, code: string, player: number) {
  const invite = new URL(page);
  invite.hash = "";
  invite.search = new URLSearchParams({ pad: code, player: String(player) }).toString();
  return invite;
}

export function inviteQr(invite: URL) {
  const qr = encodeQr(invite.href);
  const canvas = document.createElement("canvas");
  const scale = 6;
  canvas.width = (qr.size + 8) * scale;
  canvas.height = canvas.width;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "white";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "black";
  for (let y = 0; y < qr.size; y++) {
    for (let x = 0; x < qr.size; x++) {
      if (qr.isDark(y, x)) { context.fillRect((x + 4) * scale, (y + 4) * scale, scale, scale); }
    }
  }
  canvas.setAttribute("aria-label", "Scan to connect your phone");
  return canvas;
}

// One short-lived pairing room per controller. Closing a room must not close a different seat.
export function phoneConnection(apiBase: string, lost: () => void) {
  const peer = new PeerSession({ apiBase });
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const close = () => {
    if (signal.aborted) { return; }
    lifetime.abort();
    peer.close();
  };
  const fail = () => {
    if (signal.aborted) { return; }
    close();
    lost();
  };
  peer.addEventListener("statechange", event => {
    if (["failed", "closed", "disconnected"].includes((event as CustomEvent).detail.state)) { fail(); }
  }, { signal });
  for (const event of ["channel-close", "error", "signaling-closed"]) {
    peer.addEventListener(event, fail, { signal });
  }
  window.addEventListener("pagehide", close, { signal });
  return { peer, close, fail, signal };
}

export function pairController(options: {
  apiBase: string; player: number; buttons: readonly Button[]; edge: Edge;
  invite: (url: URL) => void; connected: () => void; lost: () => void;
}) {
  const { peer, close, fail, signal } = phoneConnection(options.apiBase, options.lost);
  const input = controllerInput(options.buttons.map(button => button.action), options.edge);
  const timer = setInterval(() => input.expire(performance.now()), heartbeat);
  signal.addEventListener("abort", () => { clearInterval(timer); input.release(); });
  let ready = false;
  peer.addEventListener("reliable", event => {
    const message = (event as CustomEvent).detail;
    if (!ready) {
      if (message !== "controller/1") { fail(); return; }
      peer.sendReliable({ type: "layout/1", labels: options.buttons.map(button => button.label), player: options.player });
      ready = true;
      options.connected();
    } else {
      input.accept(message, performance.now());
    }
  }, { signal });
  peer.host().then(() => {
    if (!signal.aborted && !ready) {
      options.invite(controllerInvite(location.href, String(peer.displayCode), options.player));
    }
  }).catch(fail);
  return close;
}

// Reliable press/release snapshots keep even a short tap. A bounded heartbeat protects held
// controls if a phone sleeps without firing blur, pagehide or a WebRTC disconnect.
export function playController(root: HTMLElement, apiBase: string, code: string) {
  const status = document.createElement("h1");
  status.setAttribute("role", "status");
  status.textContent = "Connecting…";
  const pad = document.createElement("div");
  pad.className = "pad";
  root.replaceChildren(status, pad);
  const { peer, signal, fail } = phoneConnection(apiBase, () => {
    pad.replaceChildren();
    status.textContent = "Disconnected. Pair again on the game screen.";
  });
  const timeout = setTimeout(fail, 25000);
  const pointers = new Map<number, number>();
  let seq = 0;
  const send = () => {
    if (signal.aborted) { return; }
    if (peer.reliable?.readyState !== "open" || peer.reliable.bufferedAmount > 4096) { fail(); return; }
    const held = new Set(pointers.values());
    peer.sendReliable({ type: "pad/1", seq: ++seq, held: [...held] });
    Array.from(pad.children).forEach((node, i) => node.classList.toggle("held", held.has(i)));
  };
  const release = () => {
    if (pointers.size) { pointers.clear(); send(); }
  };
  const timer = setInterval(() => { if (pointers.size) { send(); } }, heartbeat);
  signal.addEventListener("abort", () => { clearTimeout(timeout); clearInterval(timer); });
  window.addEventListener("blur", release, { signal });
  document.addEventListener("visibilitychange", () => { if (document.hidden) { release(); } }, { signal });
  pad.addEventListener("contextmenu", event => event.preventDefault(), { signal });
  peer.addEventListener("channel-open", event => {
    if ((event as CustomEvent).detail.kind === "reliable") { peer.sendReliable("controller/1"); }
  }, { signal });
  peer.addEventListener("reliable", event => {
    const message = (event as CustomEvent).detail;
    if (message?.type !== "layout/1" || !Number.isSafeInteger(message.player)
      || message.player < 1 || message.player > 16 || !Array.isArray(message.labels)
      || message.labels.length < 1 || message.labels.length > 16
      || !message.labels.every((label: unknown) => typeof label === "string" && label.length <= 40)) {
      fail();
      return;
    }
    clearTimeout(timeout);
    status.textContent = "Player " + message.player;
    root.dataset.player = String(message.player);
    message.labels.forEach((label: string, index: number) => {
      const button = document.createElement("button");
      button.textContent = label;
      button.addEventListener("pointerdown", event => {
        if (event.button !== 0) { return; }
        button.setPointerCapture(event.pointerId);
        pointers.set(event.pointerId, index);
        send();
      });
      const up = (event: PointerEvent) => { if (pointers.delete(event.pointerId)) { send(); } };
      button.addEventListener("pointerup", up);
      button.addEventListener("pointercancel", up);
      button.addEventListener("lostpointercapture", up);
      button.addEventListener("click", event => {
        if (event.detail === 0) {
          pointers.set(-1, index);
          send();
          pointers.delete(-1);
          send();
        }
      });
      pad.append(button);
    });
  }, { once: true, signal });
  joinPhone(peer, code, fail);
}

export function joinPhone(peer: PeerSession, code: string, fail: () => void) {
  if (!/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){2}$/.test(code)) { fail(); return; }
  peer.join(code).catch(fail);
}
