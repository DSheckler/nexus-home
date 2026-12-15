// Corre los tests con el runner de Node, igual en Windows y Linux (Node 20 a 24):
// se pasan los archivos uno por uno, sin depender de comodines de la consola.
import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const files = readdirSync("test").filter((f) => f.endsWith(".test.js")).sort().map((f) => join("test", f));
if (!files.length) { console.error("No hay tests en test/"); process.exit(1); }
const r = spawnSync(process.execPath, ["--test", ...files], { stdio: "inherit" });
process.exit(r.status ?? 1);
