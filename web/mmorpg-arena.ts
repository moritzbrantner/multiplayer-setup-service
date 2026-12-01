import {
  ArenaInviteError, NETCODE_OPTIONS, checkLobby, endpoints, inviteLink, prefill, validInvite,
} from "./mmorpg-arena-invite.js";
import { encodeQr } from "./qr-code.js";

function required<T extends Element>(selector: string): T {
  const found = document.querySelector<T>(selector);
  if (!found) { throw new Error(`Missing arena invite element ${selector}`); }
  return found;
}

const form = required<HTMLFormElement>("#invite-form");
const lobbyInput = required<HTMLInputElement>("#lobby-code");
const matchInput = required<HTMLInputElement>("#match");
const netcodeSelect = required<HTMLSelectElement>("#netcode");
const makeButton = required<HTMLButtonElement>("#make");
const status = required<HTMLElement>("#status");
const result = required<HTMLElement>("#result");
const linkView = required<HTMLInputElement>("#link");
const copyButton = required<HTMLButtonElement>("#copy");
const shareButton = required<HTMLButtonElement>("#share");
const openLink = required<HTMLAnchorElement>("#open");
const qrView = required<HTMLElement>("#qr");

const { api, game, testSetup } = endpoints(new URL(location.href));
for (const option of NETCODE_OPTIONS) { netcodeSelect.add(new Option(option.name, option.id)); }
const initial = prefill(location.search);
lobbyInput.value = initial.lobbyCode;
matchInput.value = initial.match;
netcodeSelect.value = initial.netcode;

/** The QR code as SVG built from its modules, never from markup text. */
function drawQr(text: string): void {
  const qr = encodeQr(text);
  const count = qr.size;
  const svgNs = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNs, "svg");
  // A four-module quiet zone, as scanners expect.
  svg.setAttribute("viewBox", `-4 -4 ${count + 8} ${count + 8}`);
  svg.setAttribute("shape-rendering", "crispEdges");
  let path = "";
  for (let row = 0; row < count; row += 1) {
    for (let column = 0; column < count; column += 1) {
      if (qr.isDark(row, column)) { path += `M${column} ${row}h1v1h-1z`; }
    }
  }
  const shape = document.createElementNS(svgNs, "path");
  shape.setAttribute("d", path);
  shape.setAttribute("fill", "#000");
  svg.append(shape);
  qrView.replaceChildren(svg);
}

async function make(): Promise<void> {
  result.hidden = true;
  makeButton.disabled = true;
  status.textContent = "Checking the lobby…";
  try {
    const invite = validInvite(lobbyInput.value, matchInput.value, netcodeSelect.value);
    lobbyInput.value = invite.lobbyId;
    const lobby = await checkLobby(invite.lobbyId, api);
    const link = inviteLink(invite, game, testSetup);
    linkView.value = link;
    openLink.href = link;
    drawQr(link);
    result.hidden = false;
    status.textContent = `${lobby} Share the link below.`;
  } catch (error) {
    status.textContent = error instanceof ArenaInviteError ? error.message : "Something went wrong. Try again.";
  } finally {
    makeButton.disabled = false;
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  void make();
});
for (const control of [lobbyInput, matchInput, netcodeSelect]) {
  control.addEventListener("input", () => { result.hidden = true; });
}
copyButton.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(linkView.value);
    status.textContent = "Link copied.";
  } catch {
    linkView.select();
    status.textContent = "Select the link and copy it.";
  }
});
if (typeof navigator.share === "function") {
  shareButton.hidden = false;
  shareButton.addEventListener("click", () => {
    void navigator.share({ title: "Join my arena match", url: linkView.value }).catch(() => undefined);
  });
}
if (initial.lobbyCode) { void make(); }
