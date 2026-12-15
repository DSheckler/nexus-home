// Revisión de sintaxis de todo el JavaScript (sin dependencias): npm run check
import { readdirSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

let bad = 0;
const files = ["public/js", "src"].flatMap((d) => readdirSync(d).filter((f) => f.endsWith(".js")).map((f) => join(d, f)));
for (const f of files) {
  try { execFileSync(process.execPath, ["--check", f], { stdio: "pipe" }); }
  catch (e) { bad++; console.error(`✗ ${f}\n${String(e.stderr || e.message)}`); }
}
// Scripts dentro de las páginas
for (const page of ["public/index.html", "public/movil.html"]) {
  const html = readFileSync(page, "utf8");
  [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].forEach((m, i) => {
    try { new Function(m[1]); } catch (e) { bad++; console.error(`✗ ${page} script ${i + 1}: ${e.message}`); }
  });
}
console.log(bad ? `${bad} con errores` : `Sintaxis correcta (${files.length} archivos y las páginas)`);
process.exit(bad ? 1 : 0);
