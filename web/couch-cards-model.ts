import { applyCardIntent, canPlayCard, cardViewFor, createCardGame, publicCardView } from "./card-game-model.js";
import type { Choices } from "./phone-choices.js";

export type Mode = "Duel" | "Co-op";
export const players = ["Player 1", "Player 2"] as const;
type Player = typeof players[number];
export const goal = 10;
export const drawLimit = 4;
export const rules = {
  Duel: "Empty your hand first. Match the color or number, or draw one.",
  "Co-op": "Play " + goal + " matches together before the team draws " + drawLimit + " cards.",
};

export function deal(mode: Mode, seed: number) {
  const game = createCardGame([...players], seed);
  let matches = 0;
  let draws = 0;
  function outcome() {
    if (mode === "Co-op") {
      if (matches >= goal) { return "Team wins"; }
      if (draws >= drawLimit) { return "Team out of draws"; }
    }
    if (game.winnerId) { return game.winnerId + " wins"; }
    if (!game.deck.length && !game.hands[game.currentPlayerId]!.some(card => canPlayCard(card, game.topCard))) {
      return "Stalemate";
    }
    return null;
  }

  return {
    table() {
      return { ...publicCardView(game), mode, matches, draws, outcome: outcome() };
    },
    phone(player: Player): Choices {
      const view = cardViewFor(game, player);
      const result = outcome();
      if (result) { return { status: result, hint: "Deal again on the TV", items: [] }; }
      const active = view.currentPlayerId === player;
      const items = view.hand.map(card => ({
        label: card.color + " " + card.value,
        enabled: active && canPlayCard(card, view.topCard),
      }));
      items.push({ label: "Draw one", enabled: active && view.deckCount > 0 });
      return {
        status: active ? "Your turn" : view.currentPlayerId + "’s turn",
        hint: "Match " + view.topCard.color + " or " + view.topCard.value,
        items,
      };
    },
    choose(player: Player, index: number) {
      if (outcome() || !Number.isSafeInteger(index) || !players.includes(player)) { return false; }
      const hand = game.hands[player]!;
      if (index < 0 || index > hand.length) { return false; }
      const action = index === hand.length ? { action: "draw" } : { action: "play", cardId: hand[index]!.id };
      const result = applyCardIntent(game, player, { type: "card-intent", seq: (game.lastSequences[player] ?? 0) + 1, ...action });
      if (!result.accepted) { return false; }
      if (action.action === "draw") { draws++; } else { matches++; }
      return true;
    },
  };
}
