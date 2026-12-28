# A phone is an input device for one local player

The [phone-controller repository](https://github.com/moritzbrantner/phone-controller) owns the pad, motion handling, private choices, split-screen host and static build script. The service keeps the signaling protocol, browser transport and end-to-end examples. Its browser entry points re-export the pinned library for existing links. Update the dependency and Bun lockfile together.

## Play on one display

Open **Split screen** in Race Master or Siege. Choose two, three or four **Players** before the round. The first two can use keys or phones. Players 3 and 4 each need a phone. Choose **Pair phone** above a view and scan that player's code with a phone camera. A connected phone shows its number and replaces the keys for that seat. Check **Keys** for the keyboard controls.

**Start together** waits for every view to load and every required phone to pair. The player count locks for the round. Pausing or disconnecting an active controller stops everyone and releases held inputs. A finished player's time stands even if their phone drops. Pair a fresh phone before resuming an unfinished phone-only seat. Restart to change the player count. Remaining phones stay paired and removed seats disconnect.

Each view runs its own copy of the game. Race Master compares completed run times. Siege compares victory times, with any victory ahead of a defeat. The display waits for everyone's result and names everyone sharing the fastest time. Cars do not collide and players attack separate copies of the castle. The host renders every view, so try fewer players if frames are slow. Phones load buttons only.

## Ownership and wire format

The host creates a separate PeerSession for each phone. A QR code carries the public room code and player number, so anyone with the code can try to claim that seat. Show it only to the intended player. The service exchanges signaling. Capability tokens remain inside PeerSession. There is no account, controller installation, new server route, or input relay.

The ordered DataChannel carries a controller/1 greeting, the host's layout/1 with player number and button labels, then pad/1 snapshots with an increasing safe integer sequence and a set of held button indices. A connection identifies a seat. A phone cannot name a key, choose its player or submit game state. The host resolves indices against its own action list. A press and a release are each sent immediately. While held, a snapshot repeats every 150 ms. After 750 ms of silence the receiver releases all held buttons. A closed link also releases them, pauses a running round and makes that seat available again. Pair a fresh code to replace a phone. Browser detection of a lost peer can take several seconds.

Use a direct WebRTC connection, normally on the same Wi-Fi. Guest network isolation, a VPN or a restricted browser can prevent pairing. There is no TURN fallback in this mode. HTTPS builds use the established moenarch.com signaling service. The game's origin must be allowed there. HTTP development builds use port 8787 on the page host. For a trusted LAN test, build the chosen game, serve its web/dist directory on the computer's LAN address, then run the service with BIND_ADDR set to that address and port 8787 and ALLOWED_ORIGINS set to the exact game origin. Open the LAN URL on the computer so phones get a reachable address. Loopback links work only on the same machine.

## Private choices on a phone

Use `pairChoices` from `web/phone-choices.ts` per seat when choices change with each turn. In the connected callback and after every accepted action, publish that seat’s status, hint and list of labeled choices. The ordering is the game’s mapping from indices to actions. Publish a new list whenever that mapping or its legality changes, including at the end of the round. Use `receiveChoices` on the phone and clear the rendered choices on loss. Keep the public screen on a separate projection with no hands.

The reliable channel starts with a choices/1 greeting. Each choices/1 update carries only the player number, an increasing revision, public or seat-specific text and up to 100 labeled options with enabled flags. A choose/1 response names the revision and index. The host resolves at most one enabled choice for that revision on the paired connection. The game still validates ownership, turn and move. Neither signaling nor the invite needs the list. A replacement gets a fresh connection. Only send a previous hand if the game itself can establish identity again.

[Match](../couch-play.md#match) uses the same pairing and validation for a competitive hand and a team challenge. See `web/couch-cards-model.ts`, `web-tests/couch-cards.test.ts` and `e2e/couch-cards.spec.ts`. Continuous steering or held buttons still use the pad protocol.

## Add a game

- For any game, call `pairController` in `web/phone-controller.ts` with the seat, a fixed list of actions and labels, the API origin, and handlers for invitation, input edges, connection and loss. Keep the returned closer for teardown. Use `playController` on the phone route. The host owns the mapping into the game's existing input runtime.
- For independent timed challenges, use `splitScreen` in `web/split-screen.ts`. Supply a same-origin game URL with the same explicit scenario for all players, a button list with default physical key codes and separate keyboard shortcuts, and a reader returning loading, status or a terminal elapsed tick count or loss. Use the same time units for every seat. Two views are the default. Set `maxPlayers: 3` or `maxPlayers: 4` after testing more simultaneous views. The host supplies phone-only controls for the additional views using the same action list. The host dispatches only those keys to each game's canvas. No player-selected scripts, automation parameters or save slots travel through the invite.
- Have the embedded client initialize `window.splitWaiting` before starting, load and draw while waiting, then advance only while the host releases the clock. Ignore shared controller polling and keep saved games isolated. Stage the shared modules and game-owned `split.html` and `split.ts` with `node scripts/stage-split.mts GAME_WEB_DIR OUT_DIR` from the phone-controller checkout at the exact revision the game consumes. Use Node 24 or later.
- For a shared world, use the phone API directly with one game simulation and a camera per player. Use the existing game's rules to validate actions, visibility and results. A private hand or inventory needs a separate authorized view.

Install with `bun install --frozen-lockfile --ignore-scripts`. Run `tsc -p web/tsconfig.controllers.json`, then build in web and run the phone-controller and split-screen tests under web-tests. The Playwright phone-controller and split-screen specs use real signaling and separate browser contexts. The latter covers a four-seat round, replacing a phone, comparing times and returning to two players. Game browser checks cover their input bindings. Before shipping on a new platform, check simultaneous touches, network loss, rotation, two complete rounds and solo saves on physical devices.

See the [game rollout](../couch-play.md) for the next integrations.
