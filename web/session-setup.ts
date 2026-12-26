// Initial setup ends when signaling opens. Waiting for another player and
// reconnecting an established lobby are separate parts of the lifecycle.
export function validateSetupTimeout(ms: number) {
  if (!Number.isSafeInteger(ms) || ms < 1) throw new Error("setupTimeoutMs must be a positive integer");
  if (ms > 2_147_483_647) throw new Error("setupTimeoutMs exceeds the timer range");
}

export async function runSessionSetup<T>(controller: AbortController, timeoutMs: number, label: string, setup: (signal: AbortSignal) => Promise<T>) {
  const { signal } = controller;
  const timer = setTimeout(() => controller.abort(new Error(`${label} session setup timed out`)), timeoutMs);
  // A fetch implementation or body reader may not observe cancellation.
  let onAbort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([cancelled, setup(signal)]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
}

export function waitForSignalingOpen(socket: WebSocket, label: string) {
  return new Promise<void>((resolve, reject) => {
    function finish(event: Event) {
      socket.removeEventListener("open", finish);
      socket.removeEventListener("error", finish);
      socket.removeEventListener("close", finish);
      if (event.type === "open") resolve();
      else if (event.type === "close") reject(new Error(`${label} closed before opening`));
      else reject(new Error(`Could not connect to ${label.toLowerCase()}`));
    }
    socket.addEventListener("open", finish);
    socket.addEventListener("error", finish);
    socket.addEventListener("close", finish);
  });
}
