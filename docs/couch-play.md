# Couch play across the games

The intended default is a group at one computer or TV, each person able to join with a phone. Keep a keyboard option and solo play. Use two views where each player needs their own camera. For a board everyone should see, use the large display for public play and the phones for private choices.

## First two games

Race Master and Siege use the same [controller and split-screen host](adr/phone-controllers.md). They compare two attempts on one track or castle. Both players get independent cameras, controls and results. The browser handles the round and the games keep their own rules. Native windows, more than two players and a shared interactive world are outside this first delivery.

## Proposed order

| Games | First playable mode | What must work before moving on |
| --- | --- | --- |
| Shade and the puzzle gallery | Race through the same room in Shade, then solve the same Sokoban or Fifteen Puzzle board with separate move histories. | Both views receive the same seed or level. One player's undo, retry or finish leaves the other untouched. Compare the game's own time or move count. |
| ARPG | Two adventurers in one dungeon, each with a camera and phone. | One simulation resolves attacks, loot and collisions. Disconnecting one phone leaves the other character's inventory and inputs intact. |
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
