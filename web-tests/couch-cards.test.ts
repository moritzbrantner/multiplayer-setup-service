import assert from "node:assert/strict";
import test from "node:test";
import { createCardGame } from "../web/card-game-model.js";
import { deal, drawLimit, goal, players } from "../web/couch-cards-model.js";
import { privateChoices } from "../web/phone-choices.js";

test("the public table omits hands and the deck, each seat gets exactly its own cards", () => {
  for (const mode of ["Duel", "Co-op"]) {
    const round = deal(mode, 42);
    const game = createCardGame(players, 42);
    const view = round.table();
    assert.deepEqual(Object.keys(view).sort(), [
      "currentPlayerId", "deckCount", "draws", "lastEvent", "matches", "mode", "outcome", "players",
      "topCard", "turnNumber", "type", "winnerId",
    ]);
    for (const player of players) {
      const expected = game.hands[player].map(card => card.color + " " + card.value);
      assert.deepEqual(round.phone(player).items.map(item => item.label), [...expected, "Draw one"]);
      assert.ok(!JSON.stringify(view).includes(game.hands[player][0].id));
    }
    assert.ok(round.phone(players[1]).items.every(item => !item.enabled));
    assert.equal(round.choose(players[1], 7), false);
    const illegal = round.phone(players[0]).items.findIndex(item => !item.enabled);
    assert.ok(illegal >= 0);
    assert.equal(round.choose(players[0], illegal), false);
    assert.deepEqual(round.table(), view);
    assert.equal(round.choose(players[0], 7), true);
  }
});

test("only one enabled choice for the displayed revision can cross a seat connection", () => {
  const calls = [];
  const seat = privateChoices(1, i => calls.push(i));
  const options = { status: "Pick", hint: "One", items: [
    { label: "Left", enabled: false }, { label: "Right", enabled: true, cardId: "internal" },
  ] };
  const old = seat.publish(options);
  const current = seat.publish(options);
  assert.ok(!JSON.stringify(current).includes("internal"));
  const tap = { type: "choose/1", revision: current.revision, index: 1 };
  for (const bad of [null, {}, { ...tap, revision: old.revision }, { ...tap, type: "draw" },
    ...[0, -1, "1", 1.5, 2].map(index => ({ ...tap, index }))]) {
    seat.accept(bad);
  }
  assert.deepEqual(calls, []);
  seat.accept({ ...tap, player: 2 });
  seat.accept(tap);
  assert.deepEqual(calls, [1]);
});

test("both seats contribute to a shared win, and a duel has one winner", () => {
  for (const mode of ["Co-op", "Duel"]) {
    const round = deal(mode, 1);
    for (let turn = 0; turn < 30 && !round.table().outcome; turn++) {
      const player = round.table().currentPlayerId;
      const index = round.phone(player).items.findIndex(item => item.enabled);
      assert.ok(round.choose(player, index));
    }
    const result = round.table();
    assert.equal(result.outcome, mode === "Co-op" ? "Team wins" : "Player 2 wins");
    if (mode === "Co-op") { assert.equal(result.matches, goal); }
    for (const player of players) {
      assert.deepEqual(round.phone(player).items, []);
      assert.equal(round.choose(player, 0), false);
    }
    assert.deepEqual(round.table(), result);
  }
});

test("the draw budget is shared and counts only accepted actions", () => {
  const round = deal("Co-op", 1);
  for (let i = 0; i < drawLimit; i++) {
    const player = round.table().currentPlayerId;
    assert.equal(round.choose(player, -1), false);
    assert.equal(round.table().draws, i);
    assert.equal(round.choose(player, round.phone(player).items.length - 1), true);
  }
  assert.equal(round.table().outcome, "Team out of draws");
});
