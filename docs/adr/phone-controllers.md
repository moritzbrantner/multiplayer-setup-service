# A phone is an input device for one local player

## Play on one display

Race Master and Siege use two browser views to compete on the same challenge. Open **Split screen** in the game. Choose **Pair phone** above either view and scan that player's code with a phone camera. A connected phone shows its player number and replaces the keys for that seat. Repeat for the other player or use **Keys** to see the keyboard controls. Choose **Start together** on the display. **Pause both** stops both clocks. **Restart both** reloads both views and keeps the controllers.

Each view runs its own copy of the game. Race Master compares completed run times. Siege compares victory times, with any victory ahead of a defeat. These modes do not simulate collisions between players or a jointly attacked castle. Two renderers and two simulations must fit the host's frame and memory budgets. Phones load buttons only.

## Ownership and wire format

The host creates a separate PeerSession for each phone. A QR code carries the public room code and player number, so anyone with the code can try to claim that seat. Show it only to the intended player. The service exchanges signaling. Capability tokens remain inside PeerSession. There is no account, controller installation, new server route, or input relay.

The ordered DataChannel carries a controller/1 greeting, the host's layout/1 with player number and button labels, then pad/1 snapshots with an increasing safe integer sequence and a set of held button indices. A connection identifies a seat. A phone cannot name a key, choose its player or submit game state. The host resolves indices against its own action list. A press and a release are each sent immediately. While held, a snapshot repeats every 150 ms. After 750 ms of silence the receiver releases all held buttons. A closed link also releases them, pauses a running round and makes that seat available again. Pair a fresh code to replace a phone. Browser detection of a lost peer can take several seconds.

Use a direct WebRTC connection, normally on the same Wi-Fi. Guest network isolation, a VPN or a restricted browser can prevent pairing. There is no TURN fallback in this mode. HTTPS builds use the established moenarch.com signaling service. The game's origin must be allowed there. HTTP development builds use port 8787 on the page host. For a trusted LAN test, build the chosen game, serve its web/dist directory on the computer's LAN address, then run the service with BIND_ADDR set to that address and port 8787 and ALLOWED_ORIGINS set to the exact game origin. Open the LAN URL on the computer so phones get a reachable address. Loopback links work only on the same machine.

## Add a game

- For any game, call `pairController` in `web/phone-controller.ts` with the seat, a fixed list of actions and labels, the API origin, and handlers for invitation, input edges, connection and loss. Keep the returned closer for teardown. Use `playController` on the phone route. The host owns the mapping into the game's existing input runtime.
- For two independent timed challenges, use `splitScreen` in `web/split-screen.ts`. Supply a same-origin game URL with the same explicit scenario for both players, a button list with default physical key codes and separate keyboard shortcuts, and a reader returning loading, status or a terminal elapsed tick count or loss. Both times must use the same units. The host dispatches only those keys to each game's canvas. No player-selected scripts, automation parameters or save slots travel through the invite.
- Have the embedded client initialize `window.splitWaiting` before starting, load and draw while waiting, then advance only while the host releases the clock. Ignore shared controller polling and keep saved games isolated. Stage the shared modules and game-owned `split.html` and `split.ts` with `node scripts/stage-split.mts GAME_WEB_DIR OUT_DIR` from the exact source revision the game consumes. Use Node 24 or later.
- For a shared world, use the phone API directly with one game simulation and a camera per player. Use the existing game's rules to validate actions, visibility and results. A private hand or inventory needs a separate authorized view.

Run `tsc -p web/tsconfig.controllers.json`, then build in web and run the phone-controller and split-screen tests under web-tests. The Playwright phone-controller spec uses real signaling and two independent contexts. Game browser checks cover their input bindings. Before shipping on a new platform, check simultaneous touches, network loss, rotation, two complete rounds and solo saves on physical devices.

See the [game rollout](../couch-play.md) for the next integrations.
