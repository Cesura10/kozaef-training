/**
 * Simulador en la terminal: prueba el agente de un local SIN WhatsApp.
 *   npm run probar -- negocios/mi-local.yaml
 * Escribe como cliente. Empieza la línea con "!d " para escribir como el dueño.
 */
import Anthropic from "@anthropic-ai/sdk";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { Agente } from "./agente.js";
import { cargarNegocio } from "./config.js";
import { Memoria } from "./db.js";
import { opcionesDesdeEntorno } from "./entorno.js";
import type { Canal } from "./whatsapp.js";

const archivo = process.argv[2];
if (!archivo) {
  console.error("Uso: npm run probar -- negocios/mi-local.yaml");
  process.exit(1);
}

const negocio = cargarNegocio(archivo);
const dueno = negocio.dueno.telefonos[0];
let cliente = "34999000111";

const gris = (t: string) => `\x1b[90m${t}\x1b[0m`;
const verde = (t: string) => `\x1b[32m${t}\x1b[0m`;
const amarillo = (t: string) => `\x1b[33m${t}\x1b[0m`;

const canal: Canal = {
  async enviarTexto(para, texto) {
    const quien = para === dueno ? amarillo("📱 Al dueño") : verde(`💬 Agente → +${para}`);
    console.log(`\n${quien}:\n${texto}\n`);
  },
  async avisarDueno(para, texto) {
    await this.enviarTexto(para, texto);
  },
  async marcarLeido() {},
  async descargarImagen() {
    return null;
  },
};

const memoria = new Memoria(`data/simulador-${negocio.id}.db`);
const agente = new Agente(negocio, memoria, canal, new Anthropic(), {
  ...opcionesDesdeEntorno(),
  esperaMs: 0,
  log: (m) => console.log(gris(`  · ${m}`)),
});

console.log(`
${verde(`Simulador de ${negocio.negocio.nombre}`)}  ${gris(`(modelo ${opcionesDesdeEntorno().modelo})`)}
  Escribe como cliente (+${cliente}).
  ${amarillo("!d texto")}       escribir como el dueño (prueba /ayuda)
  ${amarillo("!c 34600...")}    cambiar de cliente
  ${amarillo("!borrar")}        empezar de cero (borra la memoria del simulador)
  ${amarillo("!salir")}         terminar
`);

const rl = createInterface({ input: stdin, output: stdout });
let n = 0;
while (true) {
  const linea = (await rl.question("> ")).trim();
  if (!linea) continue;
  if (linea === "!salir") break;
  if (linea === "!borrar") {
    console.log(gris("Borra el archivo data/simulador-" + negocio.id + ".db y vuelve a arrancar."));
    continue;
  }
  if (linea.startsWith("!c ")) {
    cliente = linea.slice(3).trim();
    console.log(gris(`Ahora eres el cliente +${cliente}`));
    continue;
  }
  const comoDueno = linea.startsWith("!d ");
  await agente.recibir({ de: comoDueno ? dueno : cliente, texto: comoDueno ? linea.slice(3) : linea, waId: `sim-${Date.now()}-${n++}` });
  await agente.vaciar();
}
rl.close();
