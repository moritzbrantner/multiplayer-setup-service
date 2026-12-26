import { inviteQr, pairController, playController, type Button } from "./phone-controller.js";

type Result = number | "lost";
type View = { status: string; result?: Result };
type Game = {
  title: string;
  // Same-origin game page and fixed scenario, chosen by the game, shared by both seats.
  source: URL;
  buttons: readonly (Button & { keys: [string, string] })[];
  read: (view: Window) => View | null;
  apiBase?: string;
};

export function verdict(a: Result, b: Result) {
  if (a === "lost" && b === "lost") { return "Both lost"; }
  if (a === b) { return "Draw"; }
  return b === "lost" || (a !== "lost" && a < b) ? "Player 1 wins" : "Player 2 wins";
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

export function splitScreen(game: Game) {
  const local = new URL(location.origin);
  local.port = "8787";
  const apiBase = game.apiBase ?? (location.protocol === "https:" ? "https://moenarch.com" : local.origin);
  const code = new URL(location.href).searchParams.get("pad");
  document.title = game.title;
  if (code !== null) {
    document.body.className = "controller";
    playController(document.body, apiBase, code);
    return;
  }
  if (game.source.origin !== location.origin) { throw new Error("The game must share the host origin."); }
  const header = element("header");
  const solo = element("a", "Solo");
  solo.href = game.source.href;
  const title = element("h1", game.title);
  const start = element("button", "Start together");
  start.disabled = true;
  const again = element("button", "Restart both");
  const help = element("button", "Keys");
  const dialog = element("dialog");
  const close = element("button", "Close");
  close.onclick = () => dialog.close();
  header.append(solo, title, start, again, help);
  const main = element("main");
  document.body.replaceChildren(header, main, dialog);
  let running = false;
  let pairing = 0;

  function seat(index: 0 | 1) {
    const number = index + 1;
    const player = "Player " + number;
    const panel = element("section");
    panel.dataset.player = String(number);
    const bar = element("div");
    const status = element("output", "Loading…");
    const pair = element("button", "Pair phone");
    pair.setAttribute("aria-label", player + " · Pair phone");
    bar.append(element("strong", player), status, pair);
    const frame = element("iframe");
    frame.title = player;
    frame.tabIndex = -1;
    frame.inert = true;
    frame.allow = "gamepad 'none'";
    panel.append(bar, frame);
    main.append(panel);

    let result: Result | undefined;
    let paired = false;
    let disconnect: (() => void) | undefined;
    let loaded = false;
    let prepared = false;
    const held = new Set<string>();
    const edge = (action: string, down: boolean) => {
      if (down && (!running || result !== undefined || held.has(action))) { return; }
      if (!down && !held.has(action)) { return; }
      if (down) { held.add(action); } else { held.delete(action); }
      const canvas = frame.contentDocument?.querySelector("canvas");
      if (canvas) {
        canvas.dispatchEvent(new KeyboardEvent(down ? "keydown" : "keyup", {
          code: action, key: action, bubbles: true, cancelable: true,
        }));
      }
    };
    const release = () => { for (const action of held) { edge(action, false); } };
    const pause = (paused: boolean) => {
      if (paused) { release(); }
      if (frame.contentWindow) { Reflect.set(frame.contentWindow, "splitWaiting", paused); }
    };
    const reset = () => {
      release();
      result = undefined;
      loaded = false;
      prepared = false;
      status.textContent = "Loading…";
      const url = new URL(game.source);
      url.searchParams.set("seat", String(number));
      frame.src = url.href;
    };
    frame.onload = () => { loaded = true; };
    reset();

    function unpair() {
      disconnect?.();
      disconnect = undefined;
      paired = false;
      release();
      pair.textContent = "Pair phone";
      pair.setAttribute("aria-label", player + " · Pair phone");
    }
    pair.onclick = () => {
      if (paired) { unpair(); return; }
      if (running) { toggle(); }
      pairing = number;
      const heading = element("h2", player);
      const note = element("p", "Creating a pairing code…");
      dialog.replaceChildren(heading, note, close);
      dialog.showModal();
      disconnect = pairController({
        apiBase, player: number, buttons: game.buttons, edge,
        invite(url) {
          const link = element("a", "Open controller");
          link.href = url.href;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          note.textContent = "Scan with your phone";
          dialog.replaceChildren(heading, note, inviteQr(url), link, close);
        },
        connected() {
          release();
          paired = true;
          pair.textContent = "Disconnect";
          pair.setAttribute("aria-label", player + " · Disconnect");
          dialog.close();
        },
        lost() {
          unpair();
          if (running) { toggle(); }
          note.textContent = "Could not connect. Close this window and pair again.";
          if (dialog.open && pairing === number) { dialog.replaceChildren(heading, note, close); }
        },
      });
    };
    dialog.addEventListener("close", () => { if (pairing === number && !paired) { unpair(); } });
    return {
      reset, pause,
      blur() { if (!paired) { release(); } },
      get result() { return result; },
      key(code: string, down: boolean) {
        const button = game.buttons.find(item => item.keys[index] === code);
        if (!button || paired) { return false; }
        edge(button.action, down);
        return true;
      },
      check() {
        if (result !== undefined || (prepared && !running)) { return true; }
        if (!loaded || !frame.contentWindow) { return false; }
        if (frame.contentDocument?.body?.hasAttribute("data-failed")) {
          status.textContent = "Load failed";
          return false;
        }
        const state = game.read(frame.contentWindow);
        if (!state) { return false; }
        prepared = true;
        if (state.status !== status.textContent) { status.textContent = state.status; }
        if (state.result !== undefined) {
          result = state.result;
          pause(true);
        }
        return true;
      },
    };
  }
  const seats = [seat(0), seat(1)] as const;
  function toggle() {
    running = !running;
    for (const player of seats) { player.pause(!running || player.result !== undefined); }
    start.textContent = running ? "Pause both" : "Resume";
    start.blur();
  }
  start.onclick = toggle;
  again.onclick = () => {
    running = false;
    title.textContent = game.title;
    start.disabled = true;
    start.textContent = "Start together";
    for (const player of seats) { player.reset(); }
    again.blur();
  };
  help.onclick = () => {
    if (running) { toggle(); }
    pairing = 0;
    const table = element("table");
    const row = table.insertRow();
    for (const label of ["Control", "Player 1", "Player 2"]) { row.append(element("th", label)); }
    for (const button of game.buttons) {
      const row = table.insertRow();
      row.insertCell().textContent = button.label;
      for (const key of button.keys) { row.insertCell().textContent = key.replace(/^Key/, ""); }
    }
    dialog.replaceChildren(table, close);
    dialog.showModal();
  };
  function key(event: KeyboardEvent) {
    if (dialog.open) { return; }
    if (event.type === "keydown") {
      if (event.altKey || event.metaKey || event.ctrlKey) { return; }
      if ((event.code === "Space" || event.code === "Enter")
        && (event.target instanceof HTMLButtonElement || event.target instanceof HTMLAnchorElement)) { return; }
    }
    if (seats.some(player => player.key(event.code, event.type === "keydown"))) { event.preventDefault(); }
  }
  window.addEventListener("keydown", key);
  window.addEventListener("keyup", key);
  window.addEventListener("blur", () => { for (const player of seats) { player.blur(); } });
  document.addEventListener("visibilitychange", () => { if (document.hidden && running) { toggle(); } });
  const timer = setInterval(() => {
    const ready = seats.map(player => player.check());
    const [a, b] = seats;
    if (a.result !== undefined && b.result !== undefined) {
      if (running) { toggle(); }
      if (start.disabled && start.textContent === "Round over") { return; }
      title.textContent = verdict(a.result, b.result);
      start.textContent = "Round over";
      start.disabled = true;
    } else {
      const disabled = !ready.every(Boolean);
      if (start.disabled !== disabled) { start.disabled = disabled; }
    }
  }, 200);
  window.addEventListener("pagehide", () => clearInterval(timer), { once: true });
  window.addEventListener("pageshow", event => { if (event.persisted) { location.reload(); } });
}
