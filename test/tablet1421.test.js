// 1.42.1: arreglos visuales vistos en la tablet real (que no vuelvan).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");

test("1.42.1: hojas sin sombra (cajas grises al desplazar en el WebView)", () => {
  const css = read("public/css/tablet.css");
  assert.match(css, /\.sheet, body\[data-sky="night"\] \.sheet \{ box-shadow: none; \}/);
  assert.doesNotMatch(css, /\.sheet \{[^}]*box-shadow: var\(--nx-shadow-3\)/);
});

test("1.42.1: barra del día con horas y temperaturas", () => {
  assert.doesNotMatch(read("public/css/tablet.css"), /\.sun-temps, \.sun-ticks \{ display: none; \}/);
});

test("1.42.1: «Todos» de la agenda legible al estar elegido", () => {
  assert.match(read("public/css/cristal.css"), /\.sheet-wrap \.ag-filter\[aria-pressed="true"\] \{ background: var\(--ink\); color: var\(--on-ink\);/);
});

test("1.42.1: alarmas a lo ancho, interruptor y píldoras con su tamaño", () => {
  const css = read("public/css/tablet.css");
  assert.match(css, /\.sheet-wrap \.al-row \{ align-self: stretch; \}/);
  assert.match(css, /\.switch \{ min-height: 0; min-width: 0; height: 3\.6rem; padding: 0; \}/);
  assert.match(css, /\.pills\.top \.pill \{ position: relative; min-height: 0; \}/);
  assert.match(css, /\.pills\.top \.pill\.has-t:not\(:first-child\) \{ min-width: 0; \}/);
});

test("1.42.1: Luz con la lista entera y Luces con las acciones en una fila", () => {
  const css = read("public/css/tablet.css");
  assert.match(css, /\.note-list\.pw-break \{ max-height: none; overflow: visible; \}/);
  assert.match(css, /\.sheet-head \.sheet-tools\.lights-foot \{ flex-wrap: nowrap;/);
});

test("1.42.1: «Más» con su propio ícono, distinto del de Menú", () => {
  assert.match(read("public/js/tabletcore.js"), /\{ id: "mas", label: "Más", icon: "more",/);
  assert.match(read("public/js/icons.js"), /\n    more: s\(/);
});
