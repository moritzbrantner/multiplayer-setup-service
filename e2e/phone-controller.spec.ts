import { expect, test } from "@playwright/test";

test("two touch controllers send only their own inputs and release on disconnect", async ({ page, browser }) => {
  await page.goto("/index.html");
  await page.evaluate(async () => {
    const { pairController, inviteQr } = await import("/phone-controller.js");
    const apiBase = "http://127.0.0.1:8787";
    document.body.replaceChildren();
    for (const player of [1, 2]) {
      const row = document.createElement("section");
      const link = document.createElement("a");
      const output = document.createElement("output");
      row.append(link, output);
      document.body.append(row);
      pairController({
        apiBase, player,
        buttons: [{ action: "left", label: "Left" }, { action: "gas", label: "Drive" }],
        edge(action, down) { output.textContent += action + (down ? "+" : "-"); },
        invite(url) {
          link.href = url.href;
          link.textContent = "Pair " + player;
          row.append(inviteQr(url));
        },
        connected() { link.textContent = "Connected " + player; },
        lost() { link.textContent = "Disconnected " + player; },
      });
    }
  });
  const phones = [];
  try {
    for (const player of [1, 2]) {
      const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
      phones.push(phone);
      const url = await page.getByRole("link", { name: "Pair " + player }).getAttribute("href");
      await phone.goto(url!);
      await phone.evaluate(async () => {
        const { playController } = await import("/phone-controller.js");
        playController(document.body, "http://127.0.0.1:8787", new URL(location.href).searchParams.get("pad"));
      });
      await expect(phone.getByRole("status")).toHaveText("Player " + player);
    }
    const [one, two] = phones;
    const drive = one.getByRole("button", { name: "Drive" });
    await drive.hover();
    await one.mouse.down();
    await two.getByRole("button", { name: "Left" }).tap();
    await expect(page.locator("output")).toHaveText(["gas+", "left+left-"]);
    await one.close();
    // The input lease expires independently of the browser's slower ICE disconnect.
    await expect(page.locator("output")).toHaveText(["gas+gas-", "left+left-"], { timeout: 2500 });
    await expect(page.getByText("Disconnected 1")).toBeVisible({ timeout: 20000 });
    await two.getByRole("button", { name: "Drive" }).tap();
    await expect(page.locator("output")).toHaveText(["gas+gas-", "left+left-gas+gas-"]);
  } finally {
    await Promise.all(phones.map(phone => phone.close()));
  }
});
