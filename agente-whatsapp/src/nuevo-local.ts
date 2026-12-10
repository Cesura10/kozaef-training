/**
 * Asistente para dar de alta un local nuevo: hace las preguntas básicas y crea
 * negocios/<id>.yaml listo para completar con la carta/servicios.
 *   npm run nuevo-local
 */
import { existsSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { stringify } from "yaml";
import { DIAS, NegocioSchema } from "./config.js";

interface Plantilla {
  solicitudes: { tipos: string[]; datos_necesarios: string[]; instrucciones: string };
  catalogo: Record<string, { nombre: string; precio?: number | string; duracion?: string; descripcion?: string }[]>;
  informacion: string[];
  preguntas_frecuentes: { pregunta: string; respuesta: string }[];
}

const PLANTILLAS: Record<string, Plantilla> = {
  "restaurante / bar": {
    solicitudes: {
      tipos: ["reserva de mesa", "pedido para llevar"],
      datos_necesarios: ["nombre", "día", "hora", "número de personas"],
      instrucciones: "Para grupos de más de 10 personas, consulta siempre al dueño.",
    },
    catalogo: { Entrantes: [{ nombre: "EJEMPLO: Croquetas caseras", precio: 9 }], Principales: [], Postres: [], Bebidas: [] },
    informacion: ["EJEMPLO: Aceptamos tarjeta y Bizum.", "EJEMPLO: Tenemos opciones sin gluten (avisar al reservar).", "EJEMPLO: Terraza con 8 mesas, no reservables."],
    preguntas_frecuentes: [{ pregunta: "EJEMPLO: ¿Se admiten perros?", respuesta: "Sí, en la terraza." }],
  },
  "peluquería / estética": {
    solicitudes: { tipos: ["cita"], datos_necesarios: ["nombre", "servicio", "día", "hora preferida"], instrucciones: "Pregunta si tiene preferencia de profesional." },
    catalogo: { Servicios: [{ nombre: "EJEMPLO: Corte mujer", precio: 25, duracion: "45 min" }] },
    informacion: ["EJEMPLO: Si no puedes venir, avisa con 24 h de antelación."],
    preguntas_frecuentes: [],
  },
  "taller mecánico": {
    solicitudes: {
      tipos: ["cita para revisión", "presupuesto"],
      datos_necesarios: ["nombre", "marca y modelo del coche", "qué le pasa o qué servicio quiere", "día preferido"],
      instrucciones: "Nunca des un precio cerrado de reparaciones: los presupuestos los hace el taller tras ver el coche.",
    },
    catalogo: { Servicios: [{ nombre: "EJEMPLO: Cambio de aceite y filtro", precio: "desde 60 €" }] },
    informacion: ["EJEMPLO: Coche de sustitución bajo disponibilidad.", "EJEMPLO: Trabajamos con todas las aseguradoras."],
    preguntas_frecuentes: [],
  },
  "clínica / consulta": {
    solicitudes: { tipos: ["cita"], datos_necesarios: ["nombre", "motivo de la consulta", "día y franja preferida"], instrucciones: "Ante cualquier urgencia médica, indica llamar al 112." },
    catalogo: { Servicios: [{ nombre: "EJEMPLO: Primera consulta", precio: 50, duracion: "45 min" }] },
    informacion: ["EJEMPLO: Trabajamos con las mutuas X e Y."],
    preguntas_frecuentes: [],
  },
  "tienda / comercio": {
    solicitudes: { tipos: ["reserva de producto", "pedido"], datos_necesarios: ["nombre", "producto", "cantidad"], instrucciones: "El stock lo confirma siempre el dueño." },
    catalogo: { Productos: [{ nombre: "EJEMPLO: Producto", precio: 10 }] },
    informacion: ["EJEMPLO: Envíos a domicilio en la ciudad por 3 €."],
    preguntas_frecuentes: [],
  },
  otro: {
    solicitudes: { tipos: ["cita"], datos_necesarios: ["nombre", "qué necesita", "día preferido"], instrucciones: "" },
    catalogo: { Servicios: [] },
    informacion: [],
    preguntas_frecuentes: [],
  },
};

const rl = createInterface({ input: stdin, output: stdout });
const preguntar = async (texto: string, defecto = ""): Promise<string> => {
  const r = (await rl.question(`${texto}${defecto ? ` [${defecto}]` : ""}: `)).trim();
  return r || defecto;
};
const slug = (t: string) =>
  t
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
const telefono = (t: string) => t.replace(/\D/g, "").replace(/^00/, "");

console.log("\n🏪 Alta de un local nuevo. Pulsa Enter para aceptar lo que va entre [corchetes].\n");

const nombre = await preguntar("Nombre del local");
const id = await preguntar("Identificador interno", slug(nombre));
const tipos = Object.keys(PLANTILLAS);
tipos.forEach((t, i) => console.log(`  ${i + 1}. ${t}`));
const tipoIdx = Number(await preguntar("Tipo de negocio (número)", "1")) - 1;
const tipoPlantilla = tipos[tipoIdx] ?? "otro";
const tipo = tipoPlantilla === "otro" ? await preguntar("¿Qué tipo de negocio es? (p. ej. gimnasio, academia)") : tipoPlantilla;
const descripcion = await preguntar("Descripción corta (qué lo hace especial)");
const direccion = await preguntar("Dirección");
const tel = await preguntar("Teléfono para llamadas (opcional)");
const web = await preguntar("Web (opcional)");

console.log("\n🕒 Horario. Formato: 09:00-14:00, 17:00-20:00  o  cerrado. Enter = igual que el día anterior.");
const horario: Record<string, string> = {};
let anterior = "";
for (const d of DIAS) {
  const h = await preguntar(`  ${d}`, anterior || "cerrado");
  horario[d] = h;
  anterior = h;
}

console.log("\n👤 Dueño (recibe avisos y da órdenes al asistente)");
const telDueno = telefono(await preguntar("Móvil del dueño con prefijo (p. ej. 34600111222)"));
const nombreAgente = await preguntar("Nombre del asistente (vacío = habla como 'el equipo')");
const phoneId = await preguntar("Phone number ID de WhatsApp (Meta). Si aún no lo tienes, Enter", "000000000000000");
const tokenEnv = await preguntar("Variable de entorno con el token de WhatsApp", "WHATSAPP_TOKEN");
rl.close();

const p = PLANTILLAS[tipoPlantilla];
const ficha = {
  id,
  activo: true,
  negocio: { nombre, tipo, descripcion, direccion, como_llegar: "", telefono: tel, web, redes: {}, zona_horaria: "Europe/Madrid" },
  horario,
  festivos_y_cierres: [],
  catalogo: p.catalogo,
  informacion: p.informacion,
  preguntas_frecuentes: p.preguntas_frecuentes,
  solicitudes: p.solicitudes,
  agente: {
    nombre: nombreAgente,
    tono: "cercano y profesional, frases cortas, como un buen empleado por WhatsApp",
    idiomas: ["español", "inglés"],
    emojis: true,
    reglas_extra: [],
    mensaje_en_pausa: "",
  },
  dueno: { telefonos: [telDueno], horas_silencio_al_intervenir: 12, plantilla_aviso: "", plantilla_idioma: "es" },
  whatsapp: { phone_number_id: phoneId, token_env: tokenEnv },
};

const valida = NegocioSchema.safeParse(ficha);
if (!valida.success) {
  console.error("\n✖ Hay datos que no valen:\n" + valida.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`).join("\n"));
  process.exit(1);
}

const destino = `negocios/${id}.yaml`;
if (existsSync(destino)) {
  console.error(`\n✖ Ya existe ${destino}. Bórralo o elige otro identificador.`);
  process.exit(1);
}
const cabecera = `# Ficha de ${nombre}. Completa catálogo, información y preguntas frecuentes.
# Borra las líneas que empiezan por "EJEMPLO:" y pon los datos reales.
# Después: npm run validar -- ${destino}   y   npm run probar -- ${destino}\n`;
writeFileSync(destino, cabecera + stringify(ficha, { lineWidth: 120 }));
console.log(`\n✅ Creado ${destino}\n   1) Ábrelo y completa la carta / servicios / información.\n   2) npm run probar -- ${destino}\n`);
