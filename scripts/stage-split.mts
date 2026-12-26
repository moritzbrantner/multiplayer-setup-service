// Stage the browser entry points next to the game's wasm. No package install or network access.
import { readFile, writeFile, copyFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";

const source = new URL("../web/", import.meta.url);
const [game, out] = process.argv.slice(2);
if (!game || !out) throw new Error("usage: node stage-split.mts GAME_WEB_DIR OUT_DIR");
for (const name of ["session-setup", "session", "qr-code", "phone-controller", "split-screen", "split"]) {
  const path = name === "split" ? join(game, "split.ts") : new URL(name + ".ts", source);
  await writeFile(join(out, name + ".js"), stripTypeScriptTypes(await readFile(path, "utf8")));
}
await copyFile(new URL("split-screen.css", source), join(out, "split-screen.css"));
await copyFile(join(game, "split.html"), join(out, "split.html"));
