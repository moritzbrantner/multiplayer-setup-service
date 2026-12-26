import { controllerEndpoint, controllerInvite, joinPhone, phoneConnection } from "./phone-controller.js";

export type Choices = {
  status: string;
  hint: string;
  items: { label: string; enabled: boolean }[];
};
type Sheet = Choices & { type: "choices/1"; player: number; revision: number };

function validSheet(value: unknown): value is Sheet {
  if (!value || typeof value !== "object") { return false; }
  const sheet = value as Partial<Sheet>;
  return sheet.type === "choices/1" && Number.isSafeInteger(sheet.player)
    && sheet.player! >= 1 && sheet.player! <= 16
    && Number.isSafeInteger(sheet.revision) && sheet.revision! > 0
    && typeof sheet.status === "string" && sheet.status.length <= 100
    && typeof sheet.hint === "string" && sheet.hint.length <= 160
    && Array.isArray(sheet.items) && sheet.items.length <= 100
    && sheet.items.every(item => item && typeof item.label === "string"
      && item.label.length <= 50 && typeof item.enabled === "boolean");
}

// Each connection has its own revision counter, including across redeals.
// Resolve a tap only against the choices that were shown on that phone.
export function privateChoices(player: number, choose: (index: number) => void) {
  let revision = 0;
  let current: Sheet | undefined;
  return {
    publish({ status, hint, items }: Choices): Sheet {
      const sheet: Sheet = {
        type: "choices/1", player, revision: ++revision, status, hint,
        items: items.map(({ label, enabled }) => ({ label, enabled })),
      };
      if (!validSheet(sheet)) { throw new Error("Invalid phone choices"); }
      current = sheet;
      return sheet;
    },
    accept(value: unknown) {
      if (!current || !value || typeof value !== "object"
        || !("type" in value) || value.type !== "choose/1"
        || !("revision" in value) || value.revision !== current.revision
        || !("index" in value) || typeof value.index !== "number"
        || !Number.isSafeInteger(value.index) || !current.items[value.index]?.enabled) { return; }
      current = undefined;
      choose(value.index);
    },
  };
}

export function pairChoices(options: {
  player: number; invite: (url: URL) => void; connected: () => void;
  lost: () => void; choose: (index: number) => void;
}) {
  const { peer, close, fail, signal } = phoneConnection(controllerEndpoint(), options.lost);
  const choices = privateChoices(options.player, options.choose);
  let ready = false;
  function publish(view: Choices) {
    if (!ready || signal.aborted) { return; }
    const sheet = choices.publish(view);
    try { peer.sendReliable(sheet); } catch { fail(); }
  }
  peer.addEventListener("reliable", event => {
    const value: unknown = (event as CustomEvent).detail;
    if (ready) { choices.accept(value); return; }
    if (value !== "choices/1") { fail(); return; }
    ready = true;
    options.connected();
  }, { signal });
  peer.host().then(() => {
    if (!signal.aborted && !ready) {
      options.invite(controllerInvite(location.href, String(peer.displayCode), options.player));
    }
  }).catch(fail);
  return { close, publish };
}

export function receiveChoices(code: string, render: (sheet: Sheet, choose: (index: number) => void) => void,
  clear: () => void) {
  const { peer, signal, fail } = phoneConnection(controllerEndpoint(), clear);
  const timeout = setTimeout(fail, 25000);
  signal.addEventListener("abort", () => { clearTimeout(timeout); });
  peer.addEventListener("channel-open", event => {
    if ((event as CustomEvent).detail.kind === "reliable") {
      try { peer.sendReliable("choices/1"); } catch { fail(); }
    }
  }, { signal });
  peer.addEventListener("reliable", event => {
    const sheet: unknown = (event as CustomEvent).detail;
    if (!validSheet(sheet)) { fail(); return; }
    clearTimeout(timeout);
    render(sheet, index => {
      try { peer.sendReliable({ type: "choose/1", revision: sheet.revision, index }); }
      catch { fail(); }
    });
  }, { signal });
  joinPhone(peer, code, fail);
}
