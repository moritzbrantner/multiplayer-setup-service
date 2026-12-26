import { controllerEndpoint, inviteQr, pairController, playController, type Button } from "./phone-controller.js";

type Result = number | "lost";
type View = { status: string; result?: Result };
type Game = {
  title: string;
  // Same-origin game page and fixed scenario, chosen by the game, shared by both seats.
  source: URL;
  buttons: readonly (Button & { keys: [string, string] })[];
  read: (view: Window) => View | null;
  apiBase?: string;
  // Games opt in after checking their renderer with more simultaneous clients.
  maxPlayers?: 2 | 3 | 4;
};

export function verdict(first: Result, second: Result, ...others: Result[]) {
  const times = [first, second, ...others];
  const best = Math.min(...times.map(time => time === "lost" ? Infinity : time));
  if (best === Infinity) { return times.length === 2 ? "Both lost" : "All lost"; }
  const winners = times.flatMap((time, index) => time === best ? [index + 1] : []);
  if (winners.length === times.length) { return "Draw"; }
  if (winners.length > 1) { return "Tie · Players " + winners.join(", "); }
  return "Player " + winners[0] + " wins";
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

export function splitScreen(game: Game) {
  const apiBase = game.apiBase ?? controllerEndpoint();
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
  header.append(solo, title);
  const count = element("select");
  const maximum = game.maxPlayers ?? 2;
  for (let size = 2; size <= maximum; size++) {
    count.add(new Option(String(size), String(size)));
  }
  if (maximum > 2) {
    const label = element("label", "Players ");
    label.append(count);
    header.append(label);
  }
  header.append(start, again, help);
  const main = element("main");
  document.body.replaceChildren(header, main, dialog);
  let running = false;
  // The dialog owns just the current pending invitation. Removing a panel
  // must not leave a listener or a live phone attached to a reused number.
  let cancelInvite: (() => void) | undefined;
  dialog.onclose = () => {
    cancelInvite?.();
    cancelInvite = undefined;
  };

  function seat(index: number) {
    const number = index + 1;
    const player = "Player " + number;
    const needsPhone = index >= 2;
    const panel = element("section");
    panel.dataset.player = String(number);
    panel.setAttribute("aria-label", player);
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
    let prepared: View | null = null;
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
      prepared = null;
      status.textContent = "Loading…";
      const url = new URL(game.source);
      url.searchParams.set("seat", String(number));
      frame.src = url.href;
    };
    frame.onload = () => { loaded = true; };
    reset();

    function unpair() {
      if (running && result === undefined) { toggle(); }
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
      cancelInvite = unpair;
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
          cancelInvite = undefined;
          pair.textContent = "Disconnect";
          pair.setAttribute("aria-label", player + " · Disconnect");
          dialog.close();
        },
        lost() {
          unpair();
          note.textContent = "Could not connect. Close this window and pair again.";
          if (dialog.open && cancelInvite === unpair) {
            cancelInvite = undefined;
            dialog.replaceChildren(heading, note, close);
          }
        },
      });
    };
    return {
      reset, pause,
      remove() {
        unpair();
        panel.remove();
      },
      blur() { if (!paired) { release(); } },
      get result() { return result; },
      get hasControls() { return result !== undefined || !needsPhone || paired; },
      key(code: string, down: boolean) {
        const button = game.buttons.find(item => item.keys[index] === code);
        if (!button || paired) { return false; }
        edge(button.action, down);
        return true;
      },
      check() {
        if (result !== undefined) { return true; }
        if (!loaded || !frame.contentWindow) { return false; }
        if (frame.contentDocument?.body?.hasAttribute("data-failed")) {
          status.textContent = "Load failed";
          return false;
        }
        const state = !running && prepared ? prepared : game.read(frame.contentWindow);
        if (!state) { return false; }
        prepared = state;
        let text = state.status;
        if (needsPhone && !paired && state.result === undefined) { text = "Phone required"; }
        if (text !== status.textContent) { status.textContent = text; }
        if (state.result !== undefined) {
          result = state.result;
          pause(true);
        }
        return true;
      },
    };
  }
  const seats = [seat(0), seat(1)];
  count.onchange = () => {
    const size = Number(count.value);
    if (count.disabled || !Number.isInteger(size) || size < 2 || size > maximum) { return; }
    start.disabled = true;
    for (const removed of seats.splice(size)) { removed.remove(); }
    while (seats.length < size) { seats.push(seat(seats.length)); }
    main.dataset.players = String(size);
    again.textContent = size === 2 ? "Restart both" : "Restart all";
  };
  function toggle() {
    if (!running && (start.disabled || !seats.every(player => player.hasControls))) { return; }
    count.disabled = true;
    running = !running;
    for (const player of seats) { player.pause(!running || player.result !== undefined); }
    const pauseLabel = seats.length === 2 ? "Pause both" : "Pause all";
    start.textContent = running ? pauseLabel : "Resume";
    start.blur();
  }
  start.onclick = toggle;
  again.onclick = () => {
    running = false;
    count.disabled = false;
    title.textContent = game.title;
    start.disabled = true;
    start.textContent = "Start together";
    for (const player of seats) { player.reset(); }
    again.blur();
  };
  help.onclick = () => {
    if (running) { toggle(); }
    const table = element("table");
    const row = table.insertRow();
    for (const label of ["Control", "Player 1", "Player 2"]) { row.append(element("th", label)); }
    for (const button of game.buttons) {
      const row = table.insertRow();
      row.insertCell().textContent = button.label;
      for (const key of button.keys) { row.insertCell().textContent = key.replace(/^Key/, ""); }
    }
    dialog.replaceChildren(table);
    if (seats.length > 2) {
      const note = seats.length === 3 ? "Player 3 needs a phone." : "Players 3 and 4 each need a phone.";
      dialog.append(element("p", note));
    }
    dialog.append(close);
    dialog.showModal();
  };
  function key(event: KeyboardEvent) {
    if (dialog.open || event.target === count) { return; }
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
    const results = seats.flatMap(player => player.result === undefined ? [] : [player.result]);
    const [first, second, ...others] = results;
    if (results.length === seats.length && first !== undefined && second !== undefined) {
      if (running) { toggle(); }
      if (start.disabled && start.textContent === "Round over") { return; }
      title.textContent = verdict(first, second, ...others);
      start.textContent = "Round over";
      start.disabled = true;
    } else {
      const disabled = !running && (!ready.every(Boolean) || !seats.every(player => player.hasControls));
      if (start.disabled !== disabled) { start.disabled = disabled; }
    }
  }, 200);
  window.addEventListener("pagehide", () => clearInterval(timer), { once: true });
  window.addEventListener("pageshow", event => { if (event.persisted) { location.reload(); } });
}
