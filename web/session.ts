import { runSessionSetup, validateSetupTimeout, waitForSignalingOpen } from "./session-setup.js";

const SIGNALING_PROTOCOL = "multiplayer-setup-v1";

function toWebSocketUrl(apiBase: string, websocketPath: string, role: string) {
  const url = new URL(websocketPath, apiBase);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("role", role);
  return url;
}

async function readJson(response: Response) {
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const message = body?.error?.message ?? `Request failed with ${response.status}`;
    throw new Error(message);
  }
  return body;
}

function parseChannelMessage(event: MessageEvent) {
  if (typeof event.data !== "string") {
    return null;
  }
  try {
    return JSON.parse(event.data);
  } catch {
    return null;
  }
}

export class PeerSession extends EventTarget {
  #attempt: AbortController | null = null;
  setupTimeoutMs: number;
  apiBase: string;
  iceServers: RTCIceServer[];
  role: "host" | "guest" | null;
  roomId: string | null;
  displayCode: string | null;
  peer: RTCPeerConnection | null;
  signaling: WebSocket | null;
  reliable: RTCDataChannel | null;
  realtime: RTCDataChannel | null;
  closed: boolean;
  pendingCandidates: RTCIceCandidateInit[];
  realtimeSequence: number;
  lastRealtimeSequence: number;
  offerStarted: boolean;

  constructor({ apiBase = window.location.origin, iceServers = [], setupTimeoutMs = 10_000 }: { apiBase?: string; iceServers?: RTCIceServer[]; setupTimeoutMs?: number } = {}) {
    super();
    validateSetupTimeout(setupTimeoutMs);
    this.setupTimeoutMs = setupTimeoutMs;
    this.apiBase = apiBase;
    this.iceServers = iceServers;
    this.role = null;
    this.roomId = null;
    this.displayCode = null;
    this.peer = null;
    this.signaling = null;
    this.reliable = null;
    this.realtime = null;
    this.closed = false;
    this.pendingCandidates = [];
    this.realtimeSequence = 0;
    this.lastRealtimeSequence = -1;
    this.offerStarted = false;
  }

  async host() {
    return this.#setup("host", "/rooms");
  }

  async join(roomCode: string) {
    const normalized = String(roomCode ?? "").trim();
    if (!normalized) throw new Error("Enter a room code");
    return this.#setup("guest", `/rooms/${encodeURIComponent(normalized)}/join`);
  }

  async #setup(role: "host" | "guest", path: string) {
    if (this.closed) throw new Error("Peer session is closed");
    if (this.#attempt) throw new Error("Peer session setup has already started");
    const controller = new AbortController();
    this.#attempt = controller;
    try {
      const room = await runSessionSetup(controller, this.setupTimeoutMs, "Peer", async (signal) => {
        const response = await fetch(new URL(path, this.apiBase), { method: "POST", signal });
        signal.throwIfAborted();
        const room = await readJson(response);
        signal.throwIfAborted();
        this.role = role;
        this.roomId = room.roomId;
        this.displayCode = room.displayCode;
        this.#preparePeer();
        await this.#connectSignaling(room.websocketPath, role === "host" ? room.hostToken : room.guestToken);
        return room;
      });
      controller.signal.throwIfAborted();
      if (this.signaling?.readyState !== WebSocket.OPEN) throw new Error("Signaling closed during setup");
      this.#emit("room", { roomId: this.roomId, displayCode: this.displayCode, role });
      return room;
    } catch (error) {
      this.#release();
      this.role = this.roomId = this.displayCode = null;
      throw error;
    }
  }

  sendReliable(data: unknown) {
    this.#sendChannel(this.reliable, { v: 1, data });
  }

  sendRealtime(data: unknown) {
    this.realtimeSequence += 1;
    this.#sendChannel(this.realtime, {
      v: 1,
      seq: this.realtimeSequence,
      data,
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.#release();
    this.#emitState("closed");
  }

  #release() {
    this.#attempt?.abort(new Error("Peer session setup was cancelled"));
    this.#attempt = null;
    this.signaling?.close();
    this.reliable?.close();
    this.realtime?.close();
    this.peer?.close();
    this.signaling = this.reliable = this.realtime = this.peer = null;
    this.pendingCandidates.length = 0;
    this.offerStarted = false;
  }

  #listen<K extends keyof (RTCPeerConnectionEventMap & RTCDataChannelEventMap & WebSocketEventMap)>(
    target: EventTarget, type: K,
    listener: (event: (RTCPeerConnectionEventMap & RTCDataChannelEventMap & WebSocketEventMap)[K]) => void,
  ) {
    target.addEventListener(type, listener as EventListener, { signal: this.#attempt!.signal });
  }

  #preparePeer() {
    this.peer = new RTCPeerConnection({ iceServers: this.iceServers });
    this.#listen(this.peer, "icecandidate", (event) => {
      if (event.candidate) {
        this.#signal({ candidate: event.candidate.toJSON() });
      }
    });
    this.#listen(this.peer, "connectionstatechange", () => {
      this.#emitState(this.peer!.connectionState);
      this.#maybeReleaseSignaling();
    });
    this.#listen(this.peer, "icegatheringstatechange", () => this.#maybeReleaseSignaling());

    if (this.role === "host") {
      this.#bindChannel(
        "reliable",
        this.peer.createDataChannel("reliable", { ordered: true }),
      );
      this.#bindChannel(
        "realtime",
        this.peer.createDataChannel("realtime", {
          ordered: false,
          maxRetransmits: 0,
        }),
      );
    } else {
      this.#listen(this.peer, "datachannel", (event) => {
        if (event.channel.label === "reliable" || event.channel.label === "realtime") {
          this.#bindChannel(event.channel.label, event.channel);
        }
      });
    }
  }

  async #connectSignaling(websocketPath: string, token: string) {
    const socket = new WebSocket(
      toWebSocketUrl(this.apiBase, websocketPath, this.role!),
      [SIGNALING_PROTOCOL, `cap.${token}`],
    );
    this.signaling = socket;

    this.#listen(socket, "message", (event) => {
      this.#handleSignalingMessage(event).catch((error) => {
        if (this.signaling === socket) this.#fail(error);
      });
    });
    this.#listen(socket, "close", () => {
      if (!this.closed && this.peer?.connectionState !== "connected") {
        this.#emit("signaling-closed", {});
      }
    });
    this.#listen(socket, "error", () => {
      this.#fail(new Error("Signaling WebSocket failed"));
    });

    await waitForSignalingOpen(socket, "Signaling");
  }

  async #handleSignalingMessage(event: MessageEvent) {
    if (typeof event.data !== "string") {
      return;
    }
    const message = JSON.parse(event.data);
    switch (message.type) {
      case "connected":
        this.#emitState("signaling-connected");
        break;
      case "peer-connected":
        this.#emit("peer-connected", { peerRole: message.peerRole });
        if (this.role === "host" && !this.offerStarted) {
          this.offerStarted = true;
          await this.#startOffer();
        }
        break;
      case "peer-disconnected":
        this.#emit("peer-disconnected", { peerRole: message.peerRole });
        break;
      case "signal":
        await this.#handleSignal(message.payload);
        break;
      case "error":
        this.#fail(new Error(message.message ?? message.code ?? "Signaling error"));
        break;
      default:
        break;
    }
  }

  async #startOffer() {
    const offer = await this.peer!.createOffer();
    await this.peer!.setLocalDescription(offer);
    this.#signal({ description: this.peer!.localDescription });
  }

  async #handleSignal(payload: { description?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit }) {
    if (payload?.description) {
      await this.peer!.setRemoteDescription(payload.description);
      await this.#flushCandidates();
      if (payload.description.type === "offer") {
        const answer = await this.peer!.createAnswer();
        await this.peer!.setLocalDescription(answer);
        this.#signal({ description: this.peer!.localDescription });
      }
    }

    if (payload?.candidate) {
      if (this.peer!.remoteDescription) {
        await this.peer!.addIceCandidate(payload.candidate);
      } else {
        this.pendingCandidates.push(payload.candidate);
      }
    }
  }

  async #flushCandidates() {
    const pending = this.pendingCandidates.splice(0);
    for (const candidate of pending) {
      await this.peer!.addIceCandidate(candidate);
    }
  }

  #signal(payload: unknown) {
    if (this.signaling?.readyState === WebSocket.OPEN) {
      this.signaling.send(JSON.stringify({ type: "signal", payload }));
    }
  }

  #bindChannel(kind: "reliable" | "realtime", channel: RTCDataChannel) {
    if (kind === "reliable") {
      this.reliable = channel;
    } else {
      this.realtime = channel;
    }

    this.#listen(channel, "open", () => {
      this.#emit("channel-open", { kind });
      this.#maybeReleaseSignaling();
    });
    this.#listen(channel, "close", () => this.#emit("channel-close", { kind }));
    this.#listen(channel, "message", (event) => {
      const envelope = parseChannelMessage(event);
      if (!envelope || envelope.v !== 1) {
        return;
      }
      if (kind === "realtime") {
        if (!Number.isInteger(envelope.seq) || envelope.seq <= this.lastRealtimeSequence) {
          return;
        }
        this.lastRealtimeSequence = envelope.seq;
      }
      this.#emit(kind, envelope.data);
    });
  }

  #maybeReleaseSignaling() {
    if (
      this.peer?.connectionState === "connected" &&
      this.peer.iceGatheringState === "complete" &&
      this.reliable?.readyState === "open" &&
      this.realtime?.readyState === "open" &&
      this.signaling?.readyState === WebSocket.OPEN
    ) {
      this.signaling.close(1000, "peer-to-peer-ready");
      this.#emit("p2p-ready", {});
    }
  }

  #sendChannel(channel: RTCDataChannel | null, value: unknown) {
    if (channel?.readyState !== "open") {
      throw new Error("Peer-to-peer channel is not ready");
    }
    channel.send(JSON.stringify(value));
  }

  #emit(type: string, detail: unknown) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  #emitState(state: string) {
    this.#emit("statechange", { state });
  }

  #fail(error: unknown) {
    this.#emit("error", { error });
  }
}
