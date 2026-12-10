/**
 * Servidor: recibe los webhooks de WhatsApp Cloud API y reparte cada mensaje al agente de su local.
 * Un único servidor atiende a todos los locales (cada uno con su número de WhatsApp).
 */
import Anthropic from "@anthropic-ai/sdk";
import { createServer, type IncomingMessage } from "node:http";
import { Agente, type Entrante } from "./agente.js";
import { cargarNegocios } from "./config.js";
import { Memoria } from "./db.js";
import { opcionesDesdeEntorno } from "./entorno.js";
import { WhatsAppCloud, firmaValida } from "./whatsapp.js";

const PUERTO = Number(process.env.PORT || 3000);
const VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN || "";
const APP_SECRET = process.env.WHATSAPP_APP_SECRET || "";
const MAX_ANTIGUEDAD_S = 3600; // no contestar mensajes de hace más de 1 h (reintentos tardíos)

function exigir(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    console.error(`✖ ${msg}`);
    process.exit(1);
  }
}

exigir(VERIFY_TOKEN, "Falta WHATSAPP_VERIFY_TOKEN en el .env");
exigir(APP_SECRET, "Falta WHATSAPP_APP_SECRET en el .env (sin él cualquiera podría hacerse pasar por WhatsApp)");

const opciones = opcionesDesdeEntorno();
const memoria = new Memoria(process.env.DATOS || "data/agente.db");
const claude = new Anthropic();
const negocios = cargarNegocios(process.env.NEGOCIOS || "negocios");
exigir(negocios.length, "No hay ningún local en la carpeta negocios/ (crea uno con: npm run nuevo-local)");

const agentes = new Map<string, Agente>();
for (const n of negocios) {
  const token = process.env[n.whatsapp.token_env];
  exigir(token, `Falta la variable ${n.whatsapp.token_env} (token de WhatsApp de ${n.id})`);
  const canal = new WhatsAppCloud(n.whatsapp.phone_number_id, token, { nombre: n.dueno.plantilla_aviso, idioma: n.dueno.plantilla_idioma });
  agentes.set(n.whatsapp.phone_number_id, new Agente(n, memoria, canal, claude, opciones));
  console.log(`✔ ${n.negocio.nombre} (${n.id}) listo`);
}

// ---------- Formato del webhook de Meta ----------
interface MensajeWA {
  from: string;
  id: string;
  timestamp: string;
  type: string;
  text?: { body: string };
  image?: { id: string; caption?: string };
  button?: { text: string };
  interactive?: { button_reply?: { title: string }; list_reply?: { title: string } };
  location?: { latitude: number; longitude: number; name?: string; address?: string };
}
interface CuerpoWebhook {
  entry?: {
    changes?: {
      value?: {
        metadata?: { phone_number_id: string };
        contacts?: { wa_id: string; profile?: { name?: string } }[];
        messages?: MensajeWA[];
      };
    }[];
  }[];
}

function aEntrante(m: MensajeWA, nombre?: string): Entrante {
  const base = { de: m.from, waId: m.id, nombrePerfil: nombre };
  switch (m.type) {
    case "text":
      return { ...base, texto: m.text?.body ?? "" };
    case "image":
      return { ...base, texto: m.image?.caption ?? "", imagenMediaId: m.image?.id };
    case "button":
      return { ...base, texto: m.button?.text ?? "" };
    case "interactive":
      return { ...base, texto: m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? "" };
    case "location":
      return { ...base, texto: `[Ubicación enviada: ${m.location?.name ?? ""} ${m.location?.address ?? ""} (${m.location?.latitude}, ${m.location?.longitude})]` };
    case "audio":
      return { ...base, texto: "[El cliente ha enviado un audio que no puedes escuchar: pídele con amabilidad que lo escriba]" };
    default:
      return { ...base, texto: `[El cliente ha enviado un ${m.type} que no puedes ver: pídele que lo escriba]` };
  }
}

function procesar(cuerpo: CuerpoWebhook): void {
  for (const entry of cuerpo.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const v = change.value;
      const agente = v?.metadata && agentes.get(v.metadata.phone_number_id);
      if (!v?.messages || !agente) continue;
      for (const m of v.messages) {
        if (Date.now() / 1000 - Number(m.timestamp) > MAX_ANTIGUEDAD_S) continue;
        const nombre = v.contacts?.find((c) => c.wa_id === m.from)?.profile?.name;
        void agente.recibir(aEntrante(m, nombre)).catch((e) => console.error(`[${agente.negocio.id}]`, e));
      }
    }
  }
}

function leerCuerpo(req: IncomingMessage, limite = 1_000_000): Promise<Buffer> {
  return new Promise((ok, fallo) => {
    const trozos: Buffer[] = [];
    let total = 0;
    req.on("data", (c: Buffer) => {
      total += c.length;
      if (total > limite) {
        fallo(new Error("cuerpo demasiado grande"));
        req.destroy();
      } else trozos.push(c);
    });
    req.on("end", () => ok(Buffer.concat(trozos)));
    req.on("error", fallo);
  });
}

const servidor = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");

  if (url.pathname === "/salud") {
    res.writeHead(200, { "Content-Type": "text/plain" }).end("ok");
    return;
  }
  if (url.pathname !== "/webhook") {
    res.writeHead(404).end();
    return;
  }

  // Verificación inicial que hace Meta al configurar el webhook.
  if (req.method === "GET") {
    const ok = url.searchParams.get("hub.mode") === "subscribe" && url.searchParams.get("hub.verify_token") === VERIFY_TOKEN;
    res.writeHead(ok ? 200 : 403, { "Content-Type": "text/plain" }).end(ok ? (url.searchParams.get("hub.challenge") ?? "") : "");
    return;
  }

  if (req.method === "POST") {
    let cuerpo: Buffer;
    try {
      cuerpo = await leerCuerpo(req);
    } catch {
      res.writeHead(413).end();
      return;
    }
    if (!firmaValida(cuerpo, req.headers["x-hub-signature-256"] as string | undefined, APP_SECRET)) {
      res.writeHead(401).end();
      return;
    }
    res.writeHead(200).end(); // Meta exige respuesta rápida; procesamos después.
    try {
      procesar(JSON.parse(cuerpo.toString("utf8")) as CuerpoWebhook);
    } catch (e) {
      console.error("Webhook ilegible:", e);
    }
    return;
  }
  res.writeHead(405).end();
});

servidor.listen(PUERTO, () => console.log(`🚀 Escuchando en el puerto ${PUERTO} — webhook en /webhook (modelo ${opciones.modelo}, esfuerzo ${opciones.esfuerzo})`));

// Limpieza diaria de historial antiguo (privacidad y tamaño).
setInterval(() => memoria.limpiarAntiguos(Number(process.env.DIAS_HISTORIAL || 90)), 24 * 3_600_000).unref();

for (const senal of ["SIGINT", "SIGTERM"] as const) {
  process.on(senal, async () => {
    console.log("Apagando: termino lo que está en curso...");
    servidor.close();
    await Promise.race([Promise.all([...agentes.values()].map((a) => a.vaciar())), new Promise((r) => setTimeout(r, 15_000))]);
    process.exit(0);
  });
}
