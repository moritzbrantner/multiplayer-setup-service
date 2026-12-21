import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { PeerSession } from "../web/session.js";

const apiBase = "http://example.test";
const original = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket, RTCPeerConnection: globalThis.RTCPeerConnection };
const peers = [];
const sockets = [];
let nextSocket;

class Peer extends EventTarget {
  constructor() {
    super();
    peers.push(this);
  }
  createDataChannel() {
    return Object.assign(new EventTarget(), { close() {} });
  }
  close() { this.closed = true; }
}

class Socket extends EventTarget {
  static OPEN = 1;
  readyState = 0;
  constructor() {
    super();
    sockets.push(this);
    nextSocket.resolve(this);
    nextSocket = Promise.withResolvers();
  }
  open() {
    this.readyState = Socket.OPEN;
    this.dispatchEvent(new Event("open"));
  }
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
}

function room() {
  return Response.json({ roomId: "room", displayCode: "code", websocketPath: "/connect" });
}

beforeEach(() => {
  peers.length = sockets.length = 0;
  nextSocket = Promise.withResolvers();
  globalThis.fetch = async () => room();
  globalThis.RTCPeerConnection = Peer;
  globalThis.WebSocket = Socket;
});
afterEach(() => Object.assign(globalThis, original));

for (const operation of ["host", "join"]) {
  test(`close during ${operation} rejects even when fetch ignores cancellation`, async () => {
    const response = Promise.withResolvers();
    globalThis.fetch = () => response.promise;
    const session = new PeerSession({ apiBase });
    const setup = session[operation]("code");
    session.close();
    await assert.rejects(setup, /cancelled/);
    response.resolve(room());
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(peers.length, 0);
    assert.equal(sockets.length, 0);
    await assert.rejects(session[operation]("code"), /closed/);
  });

  test(`${operation} releases the peer on early socket close and permits a clean retry`, async () => {
    const session = new PeerSession({ apiBase });
    const rooms = [];
    session.addEventListener("room", (event) => rooms.push(event.detail));
    const first = session[operation]("code");
    (await nextSocket.promise).close();
    await assert.rejects(first, /closed before opening/);
    assert.equal(peers[0].closed, true);
    assert.equal(session.roomId, null);
    const second = session[operation]("code");
    (await nextSocket.promise).open();
    await second;
    assert.equal(rooms.length, 1);
    await assert.rejects(session.host(), /already started/);
    session.close();
    assert.equal(peers[1].closed, true);
  });
}

test("close while connecting is final and detaches the old socket", async () => {
  const session = new PeerSession({ apiBase });
  const events = [];
  for (const type of ["error", "room", "statechange", "signaling-closed"]) {
    session.addEventListener(type, (event) => events.push(event.detail.state ?? type));
  }
  const setup = session.host();
  const socket = await nextSocket.promise;
  await assert.rejects(session.join("code"), /already started/);
  session.close();
  session.close();
  await assert.rejects(setup, /cancelled/);
  assert.equal(socket.readyState, 3);
  assert.equal(peers[0].closed, true);
  socket.open();
  socket.dispatchEvent(new Event("error"));
  assert.deepEqual(events, ["closed"]);
});

test("a late body after timeout cannot replace the retry", async () => {
  const body = Promise.withResolvers();
  const session = new PeerSession({ apiBase, setupTimeoutMs: 30 });
  globalThis.fetch = async () => ({ ok: true, json: () => body.promise });
  await assert.rejects(session.host(), /timed out/);
  globalThis.fetch = async () => room();
  const retry = session.join("code");
  const socket = await nextSocket.promise;
  socket.open();
  await retry;
  body.resolve({ roomId: "late", websocketPath: "/connect" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(session.roomId, "room");
  assert.equal(session.role, "guest");
  assert.equal(session.signaling, socket);
  assert.equal(peers.length, 1);
  session.close();
});

test("setup deadlines must fit a positive timer interval", () => {
  for (const setupTimeoutMs of [0, -1, 0.5, NaN, 2 ** 31]) {
    assert.throws(() => new PeerSession({ apiBase, setupTimeoutMs }), /setupTimeoutMs/);
  }
});
