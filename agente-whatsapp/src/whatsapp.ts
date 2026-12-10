/**
 * Canal de salida. `WhatsAppCloud` habla con la API oficial de Meta (WhatsApp Cloud API).
 * El simulador implementa la misma interfaz para probar sin WhatsApp.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export interface Imagen {
  base64: string;
  mime: string;
}

export interface Canal {
  enviarTexto(para: string, texto: string): Promise<void>;
  /** Aviso al dueño. Si la ventana de 24 h está cerrada, intenta con la plantilla. */
  avisarDueno(para: string, texto: string): Promise<void>;
  marcarLeido(waMessageId: string): Promise<void>;
  descargarImagen(mediaId: string): Promise<Imagen | null>;
}

const LIMITE_TEXTO = 4000; // WhatsApp admite 4096

export function trocear(texto: string, limite = LIMITE_TEXTO): string[] {
  if (texto.length <= limite) return [texto];
  const partes: string[] = [];
  let resto = texto;
  while (resto.length > limite) {
    let corte = resto.lastIndexOf("\n", limite);
    if (corte < limite / 2) corte = resto.lastIndexOf(" ", limite);
    if (corte <= 0) corte = limite;
    partes.push(resto.slice(0, corte).trim());
    resto = resto.slice(corte).trim();
  }
  if (resto) partes.push(resto);
  return partes;
}

export class ErrorWhatsApp extends Error {
  constructor(
    message: string,
    readonly codigo: number | undefined,
  ) {
    super(message);
  }
}

/** Código de Meta cuando han pasado más de 24 h desde el último mensaje del destinatario. */
const FUERA_DE_VENTANA = 131047;

export class WhatsAppCloud implements Canal {
  private base: string;

  constructor(
    private phoneNumberId: string,
    private token: string,
    private plantilla: { nombre: string; idioma: string },
    version = process.env.WHATSAPP_API_VERSION || "v23.0",
  ) {
    this.base = `https://graph.facebook.com/${version}`;
  }

  private async post(cuerpo: Record<string, unknown>): Promise<void> {
    const res = await fetch(`${this.base}/${this.phoneNumberId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", ...cuerpo }),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: { message?: string; code?: number } };
      throw new ErrorWhatsApp(`WhatsApp ${res.status}: ${err.error?.message ?? "error desconocido"}`, err.error?.code);
    }
  }

  async enviarTexto(para: string, texto: string): Promise<void> {
    for (const parte of trocear(texto)) {
      await this.post({ recipient_type: "individual", to: para, type: "text", text: { body: parte, preview_url: false } });
    }
  }

  async avisarDueno(para: string, texto: string): Promise<void> {
    try {
      await this.enviarTexto(para, texto);
    } catch (e) {
      if (!(e instanceof ErrorWhatsApp) || e.codigo !== FUERA_DE_VENTANA || !this.plantilla.nombre) throw e;
      // Ventana de 24 h cerrada: usamos la plantilla aprobada (1 parámetro de texto en el cuerpo).
      await this.post({
        to: para,
        type: "template",
        template: {
          name: this.plantilla.nombre,
          language: { code: this.plantilla.idioma },
          components: [{ type: "body", parameters: [{ type: "text", text: texto.replace(/\s*\n+\s*/g, " · ").slice(0, 1000) }] }],
        },
      });
    }
  }

  async marcarLeido(waMessageId: string): Promise<void> {
    await this.post({ status: "read", message_id: waMessageId }).catch(() => {});
  }

  async descargarImagen(mediaId: string): Promise<Imagen | null> {
    const auth = { Authorization: `Bearer ${this.token}` };
    const meta = await fetch(`${this.base}/${mediaId}`, { headers: auth });
    if (!meta.ok) return null;
    const { url, mime_type } = (await meta.json()) as { url: string; mime_type: string };
    if (!/^image\/(jpeg|png|webp|gif)$/.test(mime_type)) return null;
    const bin = await fetch(url, { headers: auth });
    if (!bin.ok) return null;
    const buf = Buffer.from(await bin.arrayBuffer());
    if (buf.length > 5 * 1024 * 1024) return null;
    return { base64: buf.toString("base64"), mime: mime_type };
  }
}

/** Comprueba la cabecera X-Hub-Signature-256 que firma Meta con el App Secret. */
export function firmaValida(cuerpo: Buffer, cabecera: string | undefined, appSecret: string): boolean {
  if (!cabecera?.startsWith("sha256=")) return false;
  const esperada = Buffer.from("sha256=" + createHmac("sha256", appSecret).update(cuerpo).digest("hex"));
  const recibida = Buffer.from(cabecera);
  return esperada.length === recibida.length && timingSafeEqual(esperada, recibida);
}
