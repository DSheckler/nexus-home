import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
test("1.42 integración: versión, core/slow en cliente, wake y caché agenda", () => {
  assert.match(read("src/index.js"), /const VERSION = "1\.42\.0"/);
  assert.match(read("public/js/home.js"), /\/api\/home\?part=core/);
  assert.match(read("public/js/home.js"), /10 \* 60 \* 1000/);
  assert.match(read("public/js/wake.js"), /MAX_PARALLEL = 1/);
  assert.match(read("public/js/wake.js"), /MAX_PER_WINDOW = 15/);
  assert.match(read("src/calendar.js"), /CACHE_MS = 5 \* 60 \* 1000/);
});
