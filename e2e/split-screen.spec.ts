import { expect, test, type Page } from "@playwright/test";

// Only the game's canvas and its final time are fixtures. The display, frames,
// QR links, phone UI, signaling service and peer connections are the shipped code.
async function loadTrial(page: Page, url: string) {
  await page.route("**/course.html*", route => route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><canvas></canvas><script>
      window.splitWaiting = true;
      window.trial = {status:"Ready"};
      const canvas = document.querySelector("canvas");
      canvas.onkeydown = event => {
        document.body.dataset.held = "yes";
        document.body.dataset.code = event.code;
      };
      canvas.onkeyup = () => document.body.dataset.held = "no";
    </script>`,
  }));
  await page.goto(url);
  await page.addStyleTag({url: "/split-screen.css"});
  await page.evaluate(async () => {
    const { splitScreen } = await import("/split-screen.js");
    splitScreen({
      title: "Time trial", maxPlayers: 4,
      source: new URL("/course.html?track=2", location.href),
      tilt: { left: "ArrowLeft", right: "ArrowRight" },
      buttons: [
        {action: "ArrowUp", label: "Drive", keys: ["KeyW", "ArrowUp"]},
        {action: "ArrowLeft", label: "Left", keys: ["KeyA", "ArrowLeft"]},
        {action: "ArrowRight", label: "Right", keys: ["KeyD", "ArrowRight"]},
      ],
      read(view: Window) { return Reflect.get(view, "trial"); },
    });
  });
}

test("four seats gate the start, pause for a replacement and keep separate results", async ({ page, browser }) => {
  await loadTrial(page, "/index.html");
  const count = page.getByRole("combobox", { name: "Players" });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const frames = page.locator("iframe");
  await expect(frames).toHaveCount(2);
  await expect(button("Start together")).toBeEnabled();
  await count.selectOption("3");
  await expect(frames).toHaveCount(3);
  await expect(button("Start together")).toBeDisabled();
  await expect(page.getByText("Phone required")).toHaveCount(1);
  const phones: Page[] = [];
  async function connect(id: number) {
    await button("Player " + id + " · Pair phone").click();
    const href = await page.getByRole("link", { name: "Open controller" }).getAttribute("href");
    if (!href) { throw new Error("Missing controller invite"); }
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    phones.push(phone);
    await loadTrial(phone, href);
    await expect(phone.getByRole("status")).toHaveText("Player " + id);
    await expect(button("Player " + id + " · Disconnect")).toBeVisible();
    return phone;
  }
  const waiting = () => frames.evaluateAll(nodes => nodes.map(node =>
    Reflect.get((node as HTMLIFrameElement).contentWindow!, "splitWaiting")));
  const held = (id: number) => page.frameLocator('iframe[title="Player ' + id + '"]').locator("body");
  try {
    const three = await connect(3);
    await expect(button("Start together")).toBeEnabled();
    await count.selectOption("4");
    await expect(button("Start together")).toBeDisabled();
    const four = await connect(4);
    await button("Start together").click();
    await expect(count).toBeDisabled();
    expect(await waiting()).toEqual([false, false, false, false]);
    await three.evaluate(() => {
      Object.assign(DeviceOrientationEvent, { requestPermission: async () => "granted" });
    });
    await three.getByRole("button", { name: "Enable tilt" }).click();
    await expect(three.getByRole("button", { name: "Disable tilt" })).toBeVisible();
    await three.evaluate(() => {
      for (const gamma of [5, 25]) {
        window.dispatchEvent(new DeviceOrientationEvent("deviceorientation", { beta: 0, gamma }));
      }
    });
    await expect(held(3)).toHaveAttribute("data-code", "ArrowRight");
    await three.getByRole("button", { name: "Disable tilt" }).click();
    await expect(held(3)).toHaveAttribute("data-held", "no");
    await page.keyboard.down("w");
    await three.getByRole("button", { name: "Drive" }).tap();
    await four.getByRole("button", { name: "Drive" }).hover();
    await four.mouse.down();
    await expect(held(1)).toHaveAttribute("data-held", "yes");
    expect(await held(2).getAttribute("data-held")).toBeNull();
    await expect(held(3)).toHaveAttribute("data-held", "no");
    await expect(held(4)).toHaveAttribute("data-held", "yes");
    await four.close();
    await expect(button("Resume")).toBeDisabled();
    await expect(held(1)).toHaveAttribute("data-held", "no");
    await expect(held(4)).toHaveAttribute("data-held", "no");
    expect(await waiting()).toEqual([true, true, true, true]);
    await page.keyboard.up("w");
    const replacement = await connect(4);
    await button("Resume").click();
    for (const [index, time] of [15, "lost", 12, 8].entries()) {
      await frames.nth(index).evaluate((frame, result) => {
        Reflect.set((frame as HTMLIFrameElement).contentWindow!, "trial", { result, status: String(result) });
      }, time);
      await expect(page.locator("output").nth(index)).toHaveText(String(time));
      if (index < 3) { await expect(button("Pause all")).toBeEnabled(); }
    }
    await expect(page.getByRole("heading", { name: "Player 4 wins" })).toBeVisible();
    await expect(button("Round over")).toBeDisabled();
    await button("Restart all").click();
    await expect(button("Start together")).toBeEnabled();
    await count.selectOption("2");
    await expect(frames).toHaveCount(2);
    for (const phone of [three, replacement]) {
      await expect(phone.getByRole("status")).toContainText("Disconnected");
    }
    await button("Start together").click();
    await expect(button("Pause both")).toBeEnabled();
  } finally {
    await Promise.all(phones.map(phone => phone.close()));
  }
});
