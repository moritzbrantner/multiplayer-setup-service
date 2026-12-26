import { deal, drawLimit, goal, type Mode, players, rules } from "./couch-cards-model.js";
import { pairChoices, receiveChoices } from "./phone-choices.js";
import { inviteQr } from "./phone-controller.js";

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", style = "") {
  const el = document.createElement(tag);
  el.textContent = text;
  el.className = style;
  return el;
}

function face(container: HTMLElement, color: string, value: string) {
  container.classList.add("card");
  container.dataset.color = color;
  container.append(node("strong", value), node("span", color));
}

function phone(code: string) {
  const main = node("main", "", "phone");
  const bar = node("header");
  const name = node("strong", "Match");
  const cover = node("button", "Show hand");
  bar.append(name, cover);
  const title = node("h1", "Connecting…");
  title.setAttribute("role", "status");
  const hint = node("p");
  const hand = node("div", "", "hand");
  main.append(bar, title, hint, hand);
  document.body.replaceChildren(main);
  let covered = true;
  let cards: HTMLButtonElement[] = [];

  function display(hidden: boolean) {
    covered = hidden;
    cover.hidden = !cards.length;
    cover.textContent = hidden ? "Show hand" : "Hide hand";
    hand.replaceChildren();
    if (!cards.length) { return; }
    if (hidden) {
      hand.append(node("div", "?", "back"));
    } else {
      hand.append(...cards);
    }
  }
  display(true);
  cover.onclick = () => display(!covered);
  document.addEventListener("visibilitychange", () => { if (document.hidden) { display(true); } });
  window.addEventListener("blur", () => display(true));
  function clear() {
    cards = [];
    display(true);
    title.textContent = "Disconnected";
    hint.textContent = "Pair again on the TV for a new deal.";
  }
  window.addEventListener("pagehide", clear);
  receiveChoices(code, (sheet, choose) => {
    name.textContent = "Player " + sheet.player;
    title.textContent = sheet.status;
    hint.textContent = sheet.hint;
    cards = sheet.items.map(({ label, enabled }, index) => {
      const button = node("button");
      const match = /^(red|blue|green|yellow) ([0-9])$/.exec(label);
      if (match) {
        face(button, match[1]!, match[2]!);
        button.setAttribute("aria-label", "Play " + label);
      } else {
        button.textContent = label;
        button.className = "draw";
      }
      button.disabled = !enabled;
      button.onclick = () => {
        for (const card of cards) { card.disabled = true; }
        choose(index);
      };
      return button;
    });
    display(covered || !cards.length);
  }, clear);
}

function table() {
  const main = node("main", "", "table");
  const bar = node("header");
  const modes = node("div", "", "modes");
  const start = node("button", "Deal cards", "primary");
  bar.append(node("strong", "Match", "logo"), modes, start);
  const board = node("section", "", "board");
  const seats = node("footer");
  const dialog = node("dialog");
  dialog.setAttribute("aria-label", "Pair phone");
  main.append(bar, board, seats);
  document.body.replaceChildren(main, dialog);

  let mode: Mode = "Duel";
  let round: ReturnType<typeof deal> | undefined;
  let notice = "";
  const buttons = (["Duel", "Co-op"] as const).map(value => {
    const button = node("button", value);
    button.onclick = () => { mode = value; round = undefined; update(); };
    modes.append(button);
    return button;
  });

  const phones = players.map((player, index) => {
    const row = node("div", "", "seat");
    const count = node("span");
    const pair = node("button");
    row.append(node("strong", player), count, pair);
    seats.append(row);
    let link: ReturnType<typeof pairChoices> | undefined;
    let paired = false;

    function reset() {
      link?.close();
      link = undefined;
      paired = false;
      if (round) { notice = player + " disconnected. Pair again for a new deal."; }
      round = undefined;
      update();
    }
    pair.onclick = () => {
      if (paired) { reset(); return; }
      const close = node("button", "Cancel");
      close.onclick = () => dialog.close();
      const heading = node("h2", player);
      const note = node("p", "Creating a code…");
      dialog.replaceChildren(heading, note, close);
      dialog.showModal();
      dialog.onclose = () => {
        dialog.replaceChildren();
        if (!paired) { reset(); }
      };
      link = pairChoices({
        player: index + 1,
        invite(url) {
          const open = node("a", "Open on this device");
          open.href = url.href;
          open.target = "_blank";
          open.rel = "noopener noreferrer";
          note.textContent = "Scan with your phone on the same Wi-Fi.";
          dialog.replaceChildren(heading, note, inviteQr(url), open, close);
        },
        connected() {
          paired = true;
          notice = "";
          dialog.close();
          update();
        },
        lost() {
          if (!paired) {
            note.textContent = "Connection failed. Close and try again.";
            dialog.replaceChildren(heading, note, close);
          }
          reset();
        },
        choose(choice) {
          if (round?.choose(player, choice)) { update(); }
        },
      });
    };
    return {
      get connected() { return paired; },
      show(size: number | undefined, turn: boolean) {
        pair.textContent = paired ? "Disconnect" : "Pair phone";
        pair.setAttribute("aria-label", player + " · " + pair.textContent);
        count.textContent = paired ? "Connected" : "";
        if (size !== undefined) { count.textContent = size + (size === 1 ? " card" : " cards"); }
        row.classList.toggle("active", turn);
        if (paired) {
          link?.publish(round?.phone(player) ?? { status: "Connected", hint: "Waiting for a new deal", items: [] });
        }
      },
    };
  });

  function update() {
    const view = round?.table();
    const playing = Boolean(view && !view.outcome);
    const ready = phones.every(phone => phone.connected);
    for (const button of buttons) {
      button.disabled = playing;
      button.setAttribute("aria-pressed", String(mode === button.textContent));
    }
    start.disabled = !ready;
    start.classList.toggle("primary", !playing);
    start.textContent = playing ? "End round" : "Deal cards";
    board.replaceChildren();
    if (!view) {
      const fan = node("div", "", "fan");
      for (const color of ["blue", "yellow", "red"]) {
        const card = node("div");
        face(card, color, "7");
        fan.append(card);
      }
      const next = ready ? "Check both player numbers, then deal." : "Pair a phone for each player.";
      board.append(fan, node("h1", mode), node("p", rules[mode]), node("p", notice || next, "next"));
    } else {
      const status = node("h1", view.outcome ?? view.currentPlayerId + "’s turn");
      status.setAttribute("role", "status");
      const piles = node("div", "", "piles");
      const top = node("div");
      face(top, view.topCard.color, view.topCard.value);
      piles.append(node("div", String(view.deckCount), "back"), top);
      const progress = node("p", view.lastEvent);
      if (mode === "Co-op") {
        const team = node("div", "", "team");
        const track = node("progress");
        track.max = goal;
        track.value = view.matches;
        track.setAttribute("aria-label", "Team matches");
        team.append(node("strong", view.matches + " / " + goal + " matches"), track,
          node("span", view.draws + " / " + drawLimit + " draws"));
        board.append(team);
      }
      board.append(status, piles, progress);
    }
    phones.forEach((phone, i) => phone.show(view?.players[i]?.handCount, playing && view?.currentPlayerId === players[i]));
  }
  start.onclick = () => {
    if (round && !round.table().outcome) {
      round = undefined;
    } else {
      round = deal(mode, crypto.getRandomValues(new Uint32Array(1))[0]!);
    }
    update();
  };
  update();
}

const code = new URLSearchParams(location.search).get("pad");
if (code === null) { table(); } else { phone(code); }
