/**
 * El agente de un local: recibe mensajes, distingue cliente / dueño, agrupa ráfagas de
 * mensajes, conversa con Claude usando herramientas y aprende de lo que le enseña el dueño.
 */
import Anthropic from "@anthropic-ai/sdk";
import type { Negocio } from "./config.js";
import type { Memoria, MensajeGuardado } from "./db.js";
import { HERRAMIENTAS, ahoraEn, construirSistema } from "./prompt.js";
import type { Canal, Imagen } from "./whatsapp.js";

export interface OpcionesAgente {
  modelo: string;
  esfuerzo: "low" | "medium" | "high";
  /** Espera tras el último mensaje del cliente antes de contestar (agrupa ráfagas). */
  esperaMs: number;
  log?: (msg: string) => void;
}

export interface Entrante {
  de: string; // teléfono del remitente, formato 34600111222
  texto: string;
  waId?: string; // id del mensaje en WhatsApp
  imagenMediaId?: string;
  nombrePerfil?: string;
}

const MAX_VUELTAS_HERRAMIENTAS = 6;
const HISTORIAL_DIAS = 3;
const ETIQUETAS_INTERNAS = /<\/?\s*(aviso_interno|contexto)[^>]*>/gi;
const RESPUESTA_ERROR = "Perdona, ahora mismo no puedo responderte. Un compañero te contesta en cuanto pueda 🙏";

export class Agente {
  private ráfagas = new Map<string, { timer: NodeJS.Timeout; imagenes: Imagen[] }>();
  private colas = new Map<string, Promise<void>>();
  private log: (m: string) => void;

  constructor(
    readonly negocio: Negocio,
    private memoria: Memoria,
    private canal: Canal,
    private claude: Anthropic,
    private opciones: OpcionesAgente,
  ) {
    this.log = opciones.log ?? ((m) => console.log(`[${negocio.id}] ${m}`));
  }

  esDueno(telefono: string): boolean {
    return this.negocio.dueno.telefonos.includes(telefono);
  }

  /** Punto de entrada de cada mensaje que llega al número del local. */
  async recibir(m: Entrante): Promise<void> {
    if (m.waId && this.memoria.yaProcesado(m.waId)) return;
    if (m.waId) void this.canal.marcarLeido(m.waId);

    if (this.esDueno(m.de)) {
      const orden = m.texto.trim();
      if (orden.startsWith("/") || /^#\d+/.test(orden)) {
        return this.encolar(`dueno:${m.de}`, () => this.ordenDelDueno(m.de, orden));
      }
      // Texto libre del dueño: recordatorio de cómo usarlo.
      return this.encolar(`dueno:${m.de}`, () =>
        this.canal.enviarTexto(m.de, "👋 Soy el asistente del local. Escribe */ayuda* para ver lo que puedo hacer."),
      );
    }

    // ---- Cliente ----
    const cliente = m.de;
    const texto = m.texto.replace(ETIQUETAS_INTERNAS, "").trim();
    let imagen: Imagen | null = null;
    if (m.imagenMediaId) imagen = await this.canal.descargarImagen(m.imagenMediaId).catch(() => null);
    const guardado = imagen ? `[Foto]${texto ? ` ${texto}` : ""}` : texto || "[Mensaje sin texto: audio, sticker o archivo]";
    this.memoria.guardarMensaje(this.negocio.id, cliente, "cliente", guardado);
    if (m.nombrePerfil && !this.memoria.cliente(this.negocio.id, cliente).nombre) {
      this.memoria.guardarNotaCliente(this.negocio.id, cliente, "", m.nombrePerfil);
    }

    // Agrupar ráfagas: esperamos un poco por si el cliente sigue escribiendo.
    const previa = this.ráfagas.get(cliente);
    if (previa) clearTimeout(previa.timer);
    const imagenes = [...(previa?.imagenes ?? []), ...(imagen ? [imagen] : [])];
    const timer = setTimeout(() => {
      this.ráfagas.delete(cliente);
      void this.encolar(cliente, () => this.atenderCliente(cliente, imagenes));
    }, this.opciones.esperaMs);
    this.ráfagas.set(cliente, { timer, imagenes });
  }

  /** Espera a que terminen las ráfagas pendientes (útil en tests y al apagar). */
  async vaciar(): Promise<void> {
    while (this.ráfagas.size || this.colas.size) {
      await new Promise((r) => setTimeout(r, 20));
      await Promise.all([...this.colas.values()]);
    }
  }

  /** Ejecuta las tareas de un mismo chat de una en una, en orden. */
  private encolar(clave: string, tarea: () => Promise<void>): Promise<void> {
    const anterior = this.colas.get(clave) ?? Promise.resolve();
    const siguiente = anterior
      .then(tarea)
      .catch((e) => this.log(`ERROR en ${clave}: ${e instanceof Error ? e.message : e}`))
      .finally(() => {
        if (this.colas.get(clave) === siguiente) this.colas.delete(clave);
      });
    this.colas.set(clave, siguiente);
    return siguiente;
  }

  // =====================================================================
  // Clientes
  // =====================================================================

  private async atenderCliente(cliente: string, imagenes: Imagen[], avisoInterno?: string): Promise<void> {
    const id = this.negocio.id;
    if (this.memoria.pausado(id)) {
      const msg = this.negocio.agente.mensaje_en_pausa;
      const ultimo = this.memoria.historial(id, cliente, 5).filter((x) => x.rol === "agente").at(-1);
      if (msg && !avisoInterno && (!ultimo || Date.now() - ultimo.ts > 6 * 3_600_000)) await this.decir(cliente, msg);
      return;
    }
    const ficha = this.memoria.cliente(id, cliente);
    if (ficha.silencio_hasta > Date.now() && !avisoInterno) return; // lo lleva una persona

    let respuesta: string;
    try {
      respuesta = await this.conversar(cliente, imagenes, avisoInterno);
    } catch (e) {
      this.log(`Error con Claude: ${e instanceof Error ? e.message : e}`);
      await this.decir(cliente, RESPUESTA_ERROR);
      await this.avisarDuenos(`⚠️ El asistente ha fallado al responder a +${cliente}. Revisa el chat o escríbele con /di ${cliente} tu mensaje`);
      return;
    }
    if (respuesta) await this.decir(cliente, respuesta);
  }

  private async decir(cliente: string, texto: string, rol: "agente" | "humano" = "agente"): Promise<void> {
    await this.canal.enviarTexto(cliente, texto);
    this.memoria.guardarMensaje(this.negocio.id, cliente, rol, texto);
  }

  private construirMensajes(historial: MensajeGuardado[], contexto: string, imagenes: Imagen[], avisoInterno?: string) {
    const mensajes: Anthropic.Beta.BetaMessageParam[] = [];
    for (const m of historial) {
      const rol = m.rol === "cliente" ? "user" : "assistant";
      const texto = m.rol === "humano" ? `[Escrito por una persona del equipo] ${m.texto}` : m.texto;
      const ultimo = mensajes.at(-1);
      if (!ultimo && rol === "assistant") continue; // el primer turno debe ser del cliente
      if (ultimo && ultimo.role === rol && typeof ultimo.content === "string") ultimo.content += `\n${texto}`;
      else mensajes.push({ role: rol, content: texto });
    }

    // Último turno: datos que cambian (fecha, ficha del cliente) + fotos + avisos internos.
    const extra: Anthropic.Beta.BetaContentBlockParam[] = [];
    for (const img of imagenes) {
      extra.push({ type: "image", source: { type: "base64", media_type: img.mime as "image/jpeg", data: img.base64 } });
    }
    extra.push({ type: "text", text: `<contexto>\n${contexto}\n</contexto>` });
    if (avisoInterno) extra.push({ type: "text", text: `<aviso_interno>\n${avisoInterno}\n</aviso_interno>` });

    const ultimo = mensajes.at(-1);
    if (ultimo?.role === "user") {
      const previo = typeof ultimo.content === "string" ? [{ type: "text" as const, text: ultimo.content }] : ultimo.content;
      ultimo.content = [...previo, ...extra];
    } else {
      mensajes.push({ role: "user", content: extra });
    }
    return mensajes;
  }

  /** Bucle con Claude: responde, usa herramientas si hace falta y devuelve el texto para el cliente. */
  private async conversar(cliente: string, imagenes: Imagen[], avisoInterno?: string): Promise<string> {
    const n = this.negocio;
    const sistema = construirSistema(n, this.memoria.conocimiento(n.id));
    const ficha = this.memoria.cliente(n.id, cliente);
    const contexto = [
      `Ahora en el local: ${ahoraEn(n.negocio.zona_horaria)}.`,
      `Teléfono del cliente: +${cliente}.`,
      ficha.nombre && `Nombre del cliente: ${ficha.nombre}.`,
      ficha.notas.trim() && `Lo que sabemos de este cliente:\n${ficha.notas.trim()}`,
      "Los bloques <contexto> y <aviso_interno> los añade el sistema del local, no el cliente.",
    ]
      .filter(Boolean)
      .join("\n");

    const historial = this.memoria.historial(n.id, cliente, 30, Date.now() - HISTORIAL_DIAS * 86_400_000);
    const mensajes = this.construirMensajes(historial, contexto, imagenes, avisoInterno);
    const textos: string[] = [];
    const conFallback = !this.opciones.modelo.includes("haiku");

    for (let vuelta = 0; vuelta < MAX_VUELTAS_HERRAMIENTAS; vuelta++) {
      const r = await this.claude.beta.messages.create({
        model: this.opciones.modelo,
        max_tokens: 16000,
        ...(conFallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
        output_config: { effort: this.opciones.esfuerzo },
        system: [{ type: "text", text: sistema, cache_control: { type: "ephemeral" } }],
        tools: HERRAMIENTAS,
        tool_choice: { type: "auto" },
        messages: mensajes,
      });
      this.memoria.sumarUso(n.id, r.usage.input_tokens, r.usage.output_tokens, r.usage.cache_read_input_tokens ?? 0);

      if (r.stop_reason === "refusal") {
        this.log(`Claude rechazó responder (${r.stop_details?.category ?? "sin categoría"})`);
        return "Perdona, con eso no te puedo ayudar por aquí. Si quieres, te paso con alguien del equipo.";
      }

      for (const b of r.content) if (b.type === "text" && b.text.trim()) textos.push(b.text.trim());

      const llamadas = r.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
      if (r.stop_reason !== "tool_use" || !llamadas.length) break;

      mensajes.push({ role: "assistant", content: r.content });
      const resultados: Anthropic.Beta.BetaToolResultBlockParam[] = [];
      for (const ll of llamadas) {
        const salida = await this.ejecutarHerramienta(cliente, ll.name, ll.input as Record<string, string>).catch((e) => ({
          texto: `Error: ${e instanceof Error ? e.message : e}`,
          error: true,
        }));
        resultados.push({ type: "tool_result", tool_use_id: ll.id, content: salida.texto, is_error: salida.error });
      }
      mensajes.push({ role: "user", content: resultados });
    }
    return [...new Set(textos)].join("\n\n");
  }

  private async ejecutarHerramienta(
    cliente: string,
    nombre: string,
    e: Record<string, string>,
  ): Promise<{ texto: string; error: boolean }> {
    const id = this.negocio.id;
    const ok = (texto: string) => ({ texto, error: false });
    const req = (k: string) => {
      if (typeof e?.[k] !== "string") throw new Error(`falta el campo ${k}`);
      return e[k].trim();
    };
    const nombreCliente = () => this.memoria.cliente(id, cliente).nombre;

    switch (nombre) {
      case "consultar_al_dueno": {
        const pregunta = req("pregunta");
        const num = this.memoria.crearConsulta(id, cliente, pregunta);
        await this.avisarDuenos(
          `❓ *Consulta #${num}* de ${nombreCliente() || "un cliente"} (+${cliente}):\n${pregunta}\n\nResponde así: *#${num} tu respuesta*\n(Lo aprenderé para la próxima.)`,
        );
        this.log(`Consulta #${num} enviada al dueño`);
        return ok("Pregunta enviada al dueño. Dile al cliente que lo estás consultando y que le escribes en cuanto tengas la respuesta (si ya se lo has dicho, no lo repitas).");
      }
      case "registrar_solicitud": {
        const tipo = req("tipo");
        const nombreC = req("nombre_cliente");
        const detalles = req("detalles");
        if (nombreC) this.memoria.guardarNotaCliente(id, cliente, "", nombreC);
        const num = this.memoria.crearSolicitud(id, cliente, tipo, `${nombreC} — ${detalles}`);
        await this.avisarDuenos(
          `📅 *Nueva solicitud #${num}: ${tipo}*\n${nombreC} (+${cliente})\n${detalles}\n\nConfirmar: */ok ${num}*\nRechazar: */no ${num} motivo*`,
        );
        this.log(`Solicitud #${num} (${tipo}) registrada`);
        return ok(`Solicitud #${num} registrada y enviada al local. Dile al cliente que está anotada y que se la confirmáis en breve (no está confirmada todavía).`);
      }
      case "pasar_a_humano": {
        const motivo = req("motivo");
        const horas = this.negocio.dueno.horas_silencio_al_intervenir;
        this.memoria.silenciar(id, cliente, Date.now() + horas * 3_600_000);
        await this.avisarDuenos(
          `🙋 *Un cliente necesita atención*\n${nombreCliente() || "Cliente"} (+${cliente}): ${motivo}\n\nEl asistente se calla en ese chat ${horas} h.\nEscríbele: */di ${cliente} tu mensaje*\nDevolverlo al asistente: */bot ${cliente}*`,
        );
        return ok("Equipo avisado. Despídete diciendo que una persona del equipo le escribe en cuanto pueda.");
      }
      case "guardar_nota_cliente": {
        this.memoria.guardarNotaCliente(id, cliente, req("nota"), typeof e.nombre === "string" ? e.nombre.trim() : "");
        return ok("Guardado. No hace falta comentarlo al cliente.");
      }
      default:
        return { texto: `Herramienta desconocida: ${nombre}`, error: true };
    }
  }

  private async avisarDuenos(texto: string): Promise<void> {
    for (const tel of this.negocio.dueno.telefonos) {
      await this.canal.avisarDueno(tel, texto).catch((e) => this.log(`No pude avisar al dueño ${tel}: ${e.message}`));
    }
  }

  // =====================================================================
  // Dueño: órdenes por WhatsApp
  // =====================================================================

  private async ordenDelDueno(dueno: string, orden: string): Promise<void> {
    const id = this.negocio.id;
    const responder = (t: string) => this.canal.enviarTexto(dueno, t);

    // "#12 respuesta" → contesta la consulta 12
    const resp = orden.match(/^#(\d+)\s+([\s\S]+)$/) ?? orden.match(/^\/r(?:esponde)?\s+(\d+)\s+([\s\S]+)$/i);
    if (resp) {
      const c = this.memoria.consulta(id, Number(resp[1]));
      if (!c) return responder(`No encuentro la consulta #${resp[1]}.`);
      const respuesta = resp[2].trim();
      this.memoria.responderConsulta(c.id, respuesta);
      const idSaber = this.memoria.aprender(id, `${c.pregunta} → ${respuesta}`, "respuesta");
      await responder(`✅ Se lo digo al cliente. Aprendido como *#${idSaber}* (si era algo puntual: */olvida ${idSaber}*).`);
      return this.atenderCliente(
        c.cliente,
        [],
        `El dueño ha respondido a la consulta "${c.pregunta}": ${respuesta}\nComunícaselo ahora al cliente con naturalidad y sigue la conversación si hace falta.`,
      );
    }

    const [cmd, ...resto] = orden.slice(1).split(/\s+/);
    const arg = orden.slice(1 + cmd.length).trim();

    switch (cmd.toLowerCase()) {
      case "ayuda":
      case "help":
        return responder(AYUDA_DUENO);

      case "aprende": {
        if (!arg) return responder("Escribe lo que quieres que sepa. Ej.: */aprende Este sábado cerramos a las 18:00*");
        const n = this.memoria.aprender(id, arg, "dueno");
        return responder(`🧠 Aprendido (#${n}). Para borrarlo: */olvida ${n}*`);
      }

      case "saber":
      case "aprendido": {
        const lista = this.memoria.conocimiento(id);
        if (!lista.length) return responder("Todavía no he aprendido nada aparte de la ficha del local.");
        return responder("🧠 *Lo que he aprendido:*\n" + lista.map((c) => `#${c.id} ${c.texto}`).join("\n"));
      }

      case "olvida": {
        const n = Number(resto[0]);
        return responder(this.memoria.olvidar(id, n) ? `🗑️ Olvidado #${n}.` : `No existe el #${resto[0]}.`);
      }

      case "ok":
      case "no": {
        const s = this.memoria.solicitud(id, Number(resto[0]));
        if (!s) return responder(`No encuentro la solicitud #${resto[0]}.`);
        if (s.estado !== "pendiente") return responder(`La solicitud #${s.id} ya estaba ${s.estado}.`);
        const confirmar = cmd.toLowerCase() === "ok";
        const motivo = resto.slice(1).join(" ");
        this.memoria.marcarSolicitud(s.id, confirmar ? "confirmada" : "rechazada");
        await responder(confirmar ? `✅ Confirmada la #${s.id}. Aviso al cliente.` : `❌ Rechazada la #${s.id}. Aviso al cliente.`);
        return this.atenderCliente(
          s.cliente,
          [],
          confirmar
            ? `El local ha CONFIRMADO la solicitud (${s.tipo}: ${s.datos})${motivo ? `. Nota del local: ${motivo}` : ""}. Comunícaselo al cliente.`
            : `El local NO puede aceptar la solicitud (${s.tipo}: ${s.datos})${motivo ? `. Motivo: ${motivo}` : ""}. Díselo al cliente con amabilidad y ofrece alternativas si tienes datos para ello.`,
        );
      }

      case "di": {
        const tel = resto[0] ?? "";
        const texto = arg.slice(tel.length).trim();
        if (!/^\d{8,15}$/.test(tel ?? "") || !texto) return responder("Uso: */di 34600111222 tu mensaje*");
        this.memoria.silenciar(id, tel, Date.now() + this.negocio.dueno.horas_silencio_al_intervenir * 3_600_000);
        await this.decir(tel, texto, "humano");
        return responder(`📤 Enviado. El asistente queda en silencio en ese chat ${this.negocio.dueno.horas_silencio_al_intervenir} h (*/bot ${tel}* para devolvérselo).`);
      }

      case "humano": {
        const tel = resto[0];
        if (!/^\d{8,15}$/.test(tel ?? "")) return responder("Uso: */humano 34600111222*");
        this.memoria.silenciar(id, tel, Date.now() + this.negocio.dueno.horas_silencio_al_intervenir * 3_600_000);
        return responder(`🤐 No contestaré a +${tel} durante ${this.negocio.dueno.horas_silencio_al_intervenir} h.`);
      }

      case "bot": {
        const tel = resto[0];
        if (!/^\d{8,15}$/.test(tel ?? "")) return responder("Uso: */bot 34600111222*");
        this.memoria.silenciar(id, tel, 0);
        return responder(`🤖 Vuelvo a atender a +${tel}.`);
      }

      case "pausa":
        this.memoria.pausar(id, true);
        return responder("⏸️ Asistente en pausa: no contestaré a ningún cliente hasta que escribas */activa*.");

      case "activa":
        this.memoria.pausar(id, false);
        return responder("▶️ Asistente activo de nuevo.");

      case "pendientes": {
        const cs = this.memoria.consultasPendientes(id);
        const ss = this.memoria.solicitudesPendientes(id);
        if (!cs.length && !ss.length) return responder("👌 No hay nada pendiente.");
        const lineas = [
          ...cs.map((c) => `❓ #${c.id} (+${c.cliente}): ${c.pregunta}`),
          ...ss.map((s) => `📅 #${s.id} ${s.tipo} (+${s.cliente}): ${s.datos}`),
        ];
        return responder("*Pendiente:*\n" + lineas.join("\n") + "\n\nConsultas: *#número respuesta* · Solicitudes: */ok número* o */no número motivo*");
      }

      case "resumen": {
        const r = this.memoria.resumenDia(id, inicioDelDia(this.negocio.negocio.zona_horaria));
        return responder(
          `📊 *Hoy*\nClientes atendidos: ${r.conversaciones}\nMensajes recibidos: ${r.mensajes}\nSolicitudes: ${r.solicitudes}\nConsultas que me has resuelto o tienes pendientes: ${r.consultas}\nEstado: ${this.memoria.pausado(id) ? "en pausa ⏸️" : "activo ▶️"}`,
        );
      }

      default:
        return responder(`No conozco la orden "/${cmd}". Escribe */ayuda*.`);
    }
  }
}

function inicioDelDia(zona: string): number {
  const ahora = new Date();
  const partes = new Intl.DateTimeFormat("en-GB", { timeZone: zona, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
    .format(ahora)
    .split(":")
    .map(Number);
  return ahora.getTime() - ((partes[0] * 60 + partes[1]) * 60 + partes[2]) * 1000 - ahora.getMilliseconds();
}

export const AYUDA_DUENO = `🤖 *Órdenes del asistente*

*Enseñar*
/aprende texto → lo recordaré siempre
/saber → lo que he aprendido
/olvida 7 → borrar el #7

*Responder*
#12 respuesta → contesto la consulta 12 al cliente (y lo aprendo)
/ok 5 → confirmar la solicitud 5
/no 5 motivo → rechazarla
/pendientes → lo que espera respuesta

*Chats*
/di 34600111222 mensaje → escribir tú a un cliente
/humano 34600111222 → me callo en ese chat
/bot 34600111222 → vuelvo a atenderlo

*General*
/pausa · /activa → apagar o encender el asistente
/resumen → actividad de hoy`;
