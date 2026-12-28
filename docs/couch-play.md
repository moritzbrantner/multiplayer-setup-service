# Couch play across the games

The intended default is a group at one computer or TV, each person able to join with a phone. Keep a keyboard option and solo play. Use two views where each player needs their own camera. For a board everyone should see, use the large display for public play and the phones for private choices.

[Phone controller](https://github.com/moritzbrantner/phone-controller) owns the gamepad, opt-in tilt steering, private choices and split-screen display. Start with its driving and adventure test layouts when adapting controls. Each game pins the library and supplies its own actions and rules.

## Timed challenges

[Race Master](https://moenarch-games.github.io/race-master/split.html) and [Siege](https://moenarch-games.github.io/siege/split.html) use the same [controller and split-screen host](adr/phone-controllers.md). Two to four players compare independent attempts on one track or castle. The first two players can use keys, and each extra player needs a phone. Everyone has their own camera. The browser handles the round and the games keep their own rules.

In Race Master, **Enable tilt** on a supported HTTPS phone to steer while holding **Drive**. Use **Recenter** to adjust your grip. Only the resulting button states go to the host.

The [Shade integration](https://github.com/moenarch-games/shade) uses a two-player race through the same room. Each player can retry or rewind independently while the race clock continues.

## Shared world

[ARPG couch co-op](https://moenarch-games.github.io/arpg/?couch=1) runs two heroes in one dungeon. Move apart to split the camera and move close to rejoin it. Pair either or both phones, or use the keyboard. A disconnected phone pauses the game and frees that seat for keyboard control. Couch runs are temporary.

## Match

Open **Match · Couch cards** in the browser demos on the TV. Pair each phone separately using its QR code. Check that the intended people have the two player numbers before dealing. On each phone, choose **Show hand**. White outlines mark playable cards. Choose **Hide hand** before handing the device to someone else. Switching away also covers the hand.

- **Duel** ends when one player plays their last card. If the deck is empty and the active player cannot play, the round ends in stalemate.
- **Co-op** gives both players one goal. Make ten matches before drawing a fourth card between you. Tell your partner which colors or numbers you can follow. For example, playing a red zero on a red seven lets your partner follow with a green zero.
- In both modes, match the number or color of the top card, or draw one. Each action passes the turn. Use **End round** to stop early. A disconnect ends the deal. Pair a replacement and deal new cards.

The shared screen shows the last play, top card, pile size, turn, hand counts and team progress. The trusted computer runs the rules and holds the deck and both hands in memory. Someone inspecting that computer could see them. Each phone gets only its own choices. Anyone with an unused pairing code could claim that seat before the deal. For tournaments or an untrusted display, keep the full game on an independent authority, as Scrabble does with its game server.

For local play, run `bun install --frozen-lockfile` and `(cd web && bun run build)`. Serve `web/` and start the signaling service as in [the LAN instructions](adr/phone-controllers.md#ownership-and-wire-format). Open `/couch-cards.html` at that LAN origin. This page uses the same fixed signaling endpoint as the split-screen games. The endpoint selector for online lobby demos does not change it.

## Proposed order

| Games | First playable mode | What must work before moving on |
| --- | --- | --- |
| Puzzle gallery | Solve the same Sokoban or Fifteen Puzzle board with separate move histories. | Both views receive the same seed or level. One player's undo, retry or finish leaves the other untouched. Compare the game's own time or move count. |
| Shooter and Crusader | Two local fighters in one match, initially against bots. | Build a shared analog movement and aiming layout with simultaneous fire or guard. Profile two cameras, including the cost of visibility and effects, before enabling larger battles. |
| Household, My Farm, Zoo and Railhead | Share one home, farm, park or railway with independent cursors and views. | Enforce ownership and spending in the simulation. Two simultaneous edits cannot spend the same resources twice. Only the host chooses which save to overwrite. |
| Scrabble, Rune Lanes and card or board games | Keep Scrabble's existing private phone flow. Use a public board with private hands and turn actions in the others. | A scan never exposes another hand. The game checks every move and priority change. Use separate panes only for information both people may see. |
| Battle Royale | Local practice in a single match after the two-fighter controls work. | Coordinate with the shared MMORPG client. Keep guest practice isolated from accounts, persistent characters and hosted competition. |

The MMORPG itself and RTS titles such as Dustline and Medieval are deferred pending the owner's preference. Treat Raid Defense and Settlement as undecided strategy cases. Avoid committing those games to a control scheme while that question remains open.

## Acceptance for each game

1. Open a normal solo game and explicitly enter group play. Pair two physical phones, including a mixed Android and iOS pair, then play again with one phone and keyboard. No phone should load the game renderer or require an account just to send input.
2. Hold two controls on one phone while the other acts. Verify player identity, input release after locking the phone, deliberate replacement, pause, restart and return to solo. Check that saves and private information stay with their owners.
3. Finish a round, check the outcome and replay it. In shared worlds, exercise a contested action and observe the same consequence in both views.
4. Check a TV-sized screen and a smaller laptop, landscape and portrait controllers, WebGPU and WebGL, and a busy scene. Record frame time, input delay and memory on the target hardware. For native support, connect the same controller messages to the native input adapter and repeat these checks.
