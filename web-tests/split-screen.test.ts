import assert from "node:assert/strict";
import test from "node:test";
import { verdict } from "../web/split-screen.js";

test("lower time wins, a loss never beats a finish, equal times draw", () => {
  assert.equal(verdict(10, 11), "Player 1 wins");
  assert.equal(verdict(11, 10), "Player 2 wins");
  assert.equal(verdict(15, 15), "Draw");
  assert.equal(verdict(1, "lost"), "Player 1 wins");
  assert.equal(verdict("lost", 1), "Player 2 wins");
  assert.equal(verdict("lost", "lost"), "Both lost");
});

test("every seat can win and only the fastest finishers share a tie", () => {
  assert.equal(verdict(12, 8, 0), "Player 3 wins");
  assert.equal(verdict("lost", "lost", 10, 4), "Player 4 wins");
  assert.equal(verdict(9, 8, "lost", 8), "Tie · Players 2, 4");
  assert.equal(verdict(8, 8, 8, 8), "Draw");
  assert.equal(verdict("lost", "lost", "lost"), "All lost");
});
