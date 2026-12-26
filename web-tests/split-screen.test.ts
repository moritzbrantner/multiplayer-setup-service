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
