import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkLobby, endpoints, inviteLink, normalizeLobbyCode, prefill, validInvite,
} from "../web/mmorpg-arena-invite.js";

const now = 1_794_528_000_000;

test("the host's printed address prefills the page; junk is left blank", () => {
  assert.deepEqual(prefill("?lobbyId=0123456789AB&matchId=br-0000000000000002&netcode=rewind"), {
    lobbyCode: "0123456789AB", match: "2", netcode: "rewind",
  });
  assert.deepEqual(prefill("?lobbyId=nope&matchId=zone-1&netcode=x"), { lobbyCode: "", match: "1", netcode: "predicted" });
  assert.equal(normalizeLobbyCode("0l23-4567 89ab"), "0123456789AB");
});

test("the invite link opens the game's arena join flow with only public identifiers", () => {
  const link = new URL(inviteLink(validInvite("0123456789ab", "2", "predicted")));
  assert.equal(link.origin + link.pathname, "https://moenarch-games.github.io/mmorpg/");
  assert.deepEqual([...link.searchParams.keys()], ["activity", "arenaServer", "netcode"]);
  assert.equal(link.searchParams.get("activity"), "battle-royale");
  assert.equal(link.searchParams.get("arenaServer"), "https://moenarch.com/lobbies/0123456789AB/matches/br-0000000000000002");
  assert.equal(link.searchParams.get("netcode"), "predicted");
  assert.throws(() => validInvite("short", "1", "predicted"), /lobby code/);
  assert.throws(() => validInvite("0123456789AB", "zone-1", "predicted"), /match number/);
  assert.throws(() => validInvite("0123456789AB", "1", "fast"), /netcode/);
});

test("only a loopback page may point the link at a loopback game and setup service", () => {
  assert.deepEqual(endpoints(new URL("https://moenarch.com/mmorpg-arena.html?game=http://127.0.0.1:4173/mmorpg/&setupApi=http://127.0.0.1:1")), {
    api: "https://moenarch.com", game: "https://moenarch-games.github.io/mmorpg/", testSetup: null,
  });
  const local = endpoints(new URL("http://127.0.0.1:8000/mmorpg-arena.html?game=http://127.0.0.1:4173/mmorpg/&setupApi=http://127.0.0.1:8787"));
  assert.deepEqual(local, { api: "http://127.0.0.1:8787", game: "http://127.0.0.1:4173/mmorpg/", testSetup: "http://127.0.0.1:8787" });
  const link = new URL(inviteLink(validInvite("0123456789AB", "1", "baseline"), local.game, local.testSetup));
  assert.equal(link.searchParams.get("setupApi"), "http://127.0.0.1:8787");
});

test("checking a lobby reads public metadata only and explains a missing lobby", async () => {
  const calls: string[] = [];
  const status = await checkLobby("0123456789AB", "https://moenarch.com", async (url, init) => {
    calls.push(`${init?.method} ${String(url)}`);
    return Response.json({ lobbyId: "0123456789AB", participantCount: 1, maxParticipants: 16, expiresAt: now + 60_000 });
  }, now);
  assert.deepEqual(calls, ["GET https://moenarch.com/lobbies/0123456789AB"]);
  assert.match(status, /1 of 16 seats/);
  await assert.rejects(
    checkLobby("0123456789AB", "https://moenarch.com", async () => new Response(null, { status: 404 }), now),
    /No such lobby/,
  );
});

test("the QR code picks the smallest level-M version and draws its finder patterns", async () => {
  const { encodeQr } = await import("../web/qr-code.js");
  const link = inviteLink(validInvite("0123456789AB", "2", "predicted"));
  const qr = encodeQr(link);
  assert.equal(qr.size, 4 * 9 + 17, "a 177-byte link fits version 9 at level M");
  assert.equal(encodeQr("x").size, 21);
  for (const [row, column] of [[0, 0], [0, qr.size - 7], [qr.size - 7, 0]]) {
    for (let i = 0; i < 7; i += 1) {
      assert.ok(qr.isDark(row, column + i) && qr.isDark(row + 6, column + i), "finder border");
    }
    assert.ok(!qr.isDark(row + 1, column + 1) && qr.isDark(row + 3, column + 3), "finder ring and core");
  }
  assert.throws(() => encodeQr("x".repeat(3000)), /too long/);
});
