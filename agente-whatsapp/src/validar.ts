/**
 * Comprueba las fichas de negocios/ y muestra las instrucciones que recibirá el agente.
 *   npm run validar                      → todas las fichas
 *   npm run validar -- negocios/x.yaml   → una ficha y sus instrucciones completas
 */
import { readdirSync } from "node:fs";
import path from "node:path";
import { cargarNegocio } from "./config.js";
import { construirSistema } from "./prompt.js";

const archivo = process.argv[2];
const archivos = archivo
  ? [archivo]
  : readdirSync("negocios")
      .filter((f) => /\.ya?ml$/.test(f))
      .map((f) => path.join("negocios", f));

let errores = 0;
for (const a of archivos) {
  try {
    const n = cargarNegocio(a);
    console.log(`✔ ${a}: ${n.negocio.nombre} (${n.negocio.tipo}) — ${Object.values(n.catalogo).flat().length} productos/servicios, ${n.preguntas_frecuentes.length} FAQ`);
    if (archivo) console.log("\n──── Instrucciones que recibe el agente ────\n\n" + construirSistema(n, []));
  } catch (e) {
    errores++;
    console.error(`✖ ${e instanceof Error ? e.message : e}`);
  }
}
process.exit(errores ? 1 : 0);
