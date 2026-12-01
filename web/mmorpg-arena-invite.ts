// Invite links for MMORPG arena matches hosted on a player's own computer
// (multiplayer-setup-service #93, moenarch-games/mmorpg#1418).
//
// The arena host registers each match as a lobby here and prints this page's address.
// The page turns the lobby into a link that opens the MMORPG browser game's arena join
// flow. Link and QR carry only the public lobby code, match id and netcode option: the
// game joins the lobby itself, and the host's WebRTC transport carries the gameplay.

/** The MMORPG browser game (GitHub Pages). */
export const GAME_URL = "https://moenarch-games.github.io/mmorpg/";
/** The production setup service; the game reaches the lobby through it. */
export const SETUP_ORIGIN = "https://moenarch.com";

export const NETCODE_OPTIONS = [
  { id: "baseline", name: "1 · Baseline (interpolated)" },
  { id: "predicted", name: "2 · Predicted movement" },
  { id: "rewind", name: "3 · Predicted + hit rewind" },
] as const;
export type NetcodeOption = (typeof NETCODE_OPTIONS)[number]["id"];

export type ArenaInvite = { lobbyId: string; matchNumber: bigint; netcode: NetcodeOption };

export class ArenaInviteError extends Error {}

const LOBBY_ID = /^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{12}$/;
const MATCH_ID = /^br-([0-9a-f]{16})$/;
const MAX_MATCH = 0xffff_ffff_ffff_ffffn;

export function isNetcodeOption(value: string | null): value is NetcodeOption {
  return NETCODE_OPTIONS.some((option) => option.id === value);
}

/** A lobby code as typed: spaces and dashes dropped, upper case, `O`/`I`/`L` read as digits. */
export function normalizeLobbyCode(value: string): string {
  return value.replace(/[\s-]/g, "").toUpperCase().replace(/O/g, "0").replace(/[IL]/g, "1");
}

/** `br-0000000000000002` or `2`. */
export function parseMatch(value: string): bigint {
  const trimmed = value.trim();
  const routed = MATCH_ID.exec(trimmed);
  if (routed) { return BigInt(`0x${routed[1]}`); }
  if (/^[0-9]{1,20}$/.test(trimmed)) {
    const number = BigInt(trimmed);
    if (number <= MAX_MATCH) { return number; }
  }
  throw new ArenaInviteError("Enter the match number (or br-… id) the arena host printed.");
}

export function matchId(matchNumber: bigint): string {
  return `br-${matchNumber.toString(16).padStart(16, "0")}`;
}

export function validInvite(lobbyCode: string, match: string, netcode: string): ArenaInvite {
  const lobbyId = normalizeLobbyCode(lobbyCode);
  if (!LOBBY_ID.test(lobbyId)) {
    throw new ArenaInviteError("Enter the 12-character lobby code the arena host printed.");
  }
  if (!isNetcodeOption(netcode)) { throw new ArenaInviteError("Choose a netcode option."); }
  return { lobbyId, matchNumber: parseMatch(match), netcode };
}

/** The page's prefilled values from the address the arena host printed; anything invalid is left blank. */
export function prefill(search: string): { lobbyCode: string; match: string; netcode: NetcodeOption } {
  const params = new URLSearchParams(search);
  const lobbyCode = normalizeLobbyCode(params.get("lobbyId") ?? "");
  let match = "1";
  try { match = parseMatch(params.get("matchId") ?? "").toString(); } catch { /* default match */ }
  const netcode = params.get("netcode");
  return { lobbyCode: LOBBY_ID.test(lobbyCode) ? lobbyCode : "", match, netcode: isNetcodeOption(netcode) ? netcode : "predicted" };
}

function loopback(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
}

/**
 * Where the page and the link point. Production: this origin's setup API and the public
 * game. A loopback page (local acceptance) may name a loopback game build with `game`;
 * its link then also names this loopback setup service.
 */
export function endpoints(page: URL): { api: string; game: string; testSetup: string | null } {
  if (!loopback(page.hostname)) { return { api: page.origin, game: GAME_URL, testSetup: null }; }
  const params = page.searchParams;
  const api = params.get("setupApi") ?? page.origin;
  let game = GAME_URL;
  try {
    const requested = new URL(params.get("game") ?? "");
    if (requested.protocol === "http:" && loopback(requested.hostname)) { game = requested.href; }
  } catch { /* the public game */ }
  return { api, game, testSetup: api };
}

/** The shareable link: the game's arena join flow for this lobby's match. */
export function inviteLink(invite: ArenaInvite, game: string = GAME_URL, testSetup: string | null = null): string {
  const url = new URL(game);
  url.search = "";
  url.hash = "";
  url.searchParams.set("activity", "battle-royale");
  url.searchParams.set("arenaServer", `${SETUP_ORIGIN}/lobbies/${invite.lobbyId}/matches/${matchId(invite.matchNumber)}`);
  url.searchParams.set("netcode", invite.netcode);
  if (testSetup) { url.searchParams.set("setupApi", testSetup); }
  return url.href;
}

/**
 * Reads the lobby's public metadata, without joining it or taking a seat, so a stale or
 * mistyped code is caught before the link is shared.
 */
export async function checkLobby(
  lobbyId: string,
  apiOrigin: string,
  request: typeof fetch = fetch,
  now: number = Date.now(),
): Promise<string> {
  let response: Response;
  try {
    response = await request(new URL(`/lobbies/${lobbyId}`, apiOrigin), {
      method: "GET",
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw new ArenaInviteError("Cannot reach the lobby service. Check your connection and try again.");
  }
  if (response.status === 404) {
    throw new ArenaInviteError("No such lobby: check the code, or restart the arena host for a new one.");
  }
  if (!response.ok) { throw new ArenaInviteError("The lobby service is unavailable. Try again shortly."); }
  const data: unknown = await response.json();
  if (
    typeof data !== "object" || data === null ||
    !("lobbyId" in data) || data.lobbyId !== lobbyId ||
    !("participantCount" in data) || typeof data.participantCount !== "number" ||
    !("maxParticipants" in data) || typeof data.maxParticipants !== "number" ||
    !("expiresAt" in data) || typeof data.expiresAt !== "number"
  ) {
    throw new ArenaInviteError("The lobby service returned invalid metadata. Try again.");
  }
  if (data.expiresAt <= now) {
    throw new ArenaInviteError("This lobby has expired. Restart the arena host for a new one.");
  }
  const free = data.maxParticipants - data.participantCount;
  return `Lobby ${lobbyId} is open: ${data.participantCount} of ${data.maxParticipants} seats taken, the host included` +
    `${free <= 0 ? " (full right now)" : ""}.`;
}
