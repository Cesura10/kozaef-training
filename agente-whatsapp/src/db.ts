/**
 * Memoria del agente: SQLite (incluido en Node 22, sin dependencias nativas).
 * Un solo archivo para todos los locales; cada fila lleva su `negocio`.
 */
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";

export type Rol = "cliente" | "agente" | "humano";

export interface MensajeGuardado {
  rol: Rol;
  texto: string;
  ts: number;
}
export interface Conocimiento {
  id: number;
  texto: string;
  origen: string;
  creado: number;
}
export interface Consulta {
  id: number;
  negocio: string;
  cliente: string;
  pregunta: string;
  estado: string;
}
export interface Solicitud {
  id: number;
  cliente: string;
  tipo: string;
  datos: string;
  estado: string;
  creado: number;
}

export class Memoria {
  private db: DatabaseSync;

  constructor(archivo: string) {
    if (archivo !== ":memory:") mkdirSync(path.dirname(archivo), { recursive: true });
    this.db = new DatabaseSync(archivo);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS mensajes (
        id INTEGER PRIMARY KEY, negocio TEXT NOT NULL, cliente TEXT NOT NULL,
        rol TEXT NOT NULL, texto TEXT NOT NULL, ts INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS ix_mensajes ON mensajes(negocio, cliente, ts);
      CREATE TABLE IF NOT EXISTS procesados (wa_id TEXT PRIMARY KEY, ts INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS clientes (
        negocio TEXT NOT NULL, cliente TEXT NOT NULL, nombre TEXT DEFAULT '',
        notas TEXT DEFAULT '', silencio_hasta INTEGER DEFAULT 0, ultimo_msg INTEGER DEFAULT 0,
        PRIMARY KEY (negocio, cliente));
      CREATE TABLE IF NOT EXISTS conocimiento (
        id INTEGER PRIMARY KEY, negocio TEXT NOT NULL, texto TEXT NOT NULL,
        origen TEXT NOT NULL, creado INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS consultas (
        id INTEGER PRIMARY KEY, negocio TEXT NOT NULL, cliente TEXT NOT NULL, pregunta TEXT NOT NULL,
        estado TEXT NOT NULL DEFAULT 'pendiente', respuesta TEXT DEFAULT '', creado INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS solicitudes (
        id INTEGER PRIMARY KEY, negocio TEXT NOT NULL, cliente TEXT NOT NULL, tipo TEXT NOT NULL,
        datos TEXT NOT NULL, estado TEXT NOT NULL DEFAULT 'pendiente', creado INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS estado (negocio TEXT PRIMARY KEY, pausado INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS uso (
        negocio TEXT NOT NULL, dia TEXT NOT NULL, peticiones INTEGER DEFAULT 0,
        entrada INTEGER DEFAULT 0, salida INTEGER DEFAULT 0, cache INTEGER DEFAULT 0,
        PRIMARY KEY (negocio, dia));
    `);
  }

  // ---------- Deduplicación (Meta reintenta webhooks) ----------
  yaProcesado(waId: string): boolean {
    const r = this.db.prepare("INSERT OR IGNORE INTO procesados (wa_id, ts) VALUES (?, ?)").run(waId, Date.now());
    return r.changes === 0;
  }

  // ---------- Conversación ----------
  guardarMensaje(negocio: string, cliente: string, rol: Rol, texto: string): void {
    const ts = Date.now();
    this.db.prepare("INSERT INTO mensajes (negocio, cliente, rol, texto, ts) VALUES (?, ?, ?, ?, ?)").run(negocio, cliente, rol, texto, ts);
    this.db
      .prepare(
        `INSERT INTO clientes (negocio, cliente, ultimo_msg) VALUES (?, ?, ?)
         ON CONFLICT(negocio, cliente) DO UPDATE SET ultimo_msg = excluded.ultimo_msg`,
      )
      .run(negocio, cliente, ts);
  }

  historial(negocio: string, cliente: string, limite = 30, desdeMs = 0): MensajeGuardado[] {
    const filas = this.db
      .prepare(
        `SELECT rol, texto, ts FROM mensajes WHERE negocio = ? AND cliente = ? AND ts >= ?
         ORDER BY ts DESC, id DESC LIMIT ?`,
      )
      .all(negocio, cliente, desdeMs, limite) as unknown as MensajeGuardado[];
    return filas.reverse();
  }

  // ---------- Clientes ----------
  cliente(negocio: string, cliente: string): { nombre: string; notas: string; silencio_hasta: number } {
    const fila = this.db
      .prepare("SELECT nombre, notas, silencio_hasta FROM clientes WHERE negocio = ? AND cliente = ?")
      .get(negocio, cliente) as { nombre: string; notas: string; silencio_hasta: number } | undefined;
    return fila ?? { nombre: "", notas: "", silencio_hasta: 0 };
  }

  guardarNotaCliente(negocio: string, cliente: string, nota: string, nombre?: string): void {
    const actual = this.cliente(negocio, cliente);
    const notas = [actual.notas, nota].filter(Boolean).join("\n").split("\n").slice(-15).join("\n");
    this.db
      .prepare(
        `INSERT INTO clientes (negocio, cliente, nombre, notas) VALUES (?, ?, ?, ?)
         ON CONFLICT(negocio, cliente) DO UPDATE SET notas = excluded.notas,
           nombre = CASE WHEN excluded.nombre != '' THEN excluded.nombre ELSE clientes.nombre END`,
      )
      .run(negocio, cliente, nombre ?? "", notas);
  }

  silenciar(negocio: string, cliente: string, hastaMs: number): void {
    this.db
      .prepare(
        `INSERT INTO clientes (negocio, cliente, silencio_hasta) VALUES (?, ?, ?)
         ON CONFLICT(negocio, cliente) DO UPDATE SET silencio_hasta = excluded.silencio_hasta`,
      )
      .run(negocio, cliente, hastaMs);
  }

  // ---------- Conocimiento aprendido (solo lo enseña el dueño) ----------
  aprender(negocio: string, texto: string, origen: "dueno" | "respuesta"): number {
    const r = this.db
      .prepare("INSERT INTO conocimiento (negocio, texto, origen, creado) VALUES (?, ?, ?, ?)")
      .run(negocio, texto.trim(), origen, Date.now());
    return Number(r.lastInsertRowid);
  }

  olvidar(negocio: string, id: number): boolean {
    return this.db.prepare("DELETE FROM conocimiento WHERE negocio = ? AND id = ?").run(negocio, id).changes > 0;
  }

  conocimiento(negocio: string): Conocimiento[] {
    return this.db
      .prepare("SELECT id, texto, origen, creado FROM conocimiento WHERE negocio = ? ORDER BY id")
      .all(negocio) as unknown as Conocimiento[];
  }

  // ---------- Consultas al dueño ----------
  crearConsulta(negocio: string, cliente: string, pregunta: string): number {
    const r = this.db
      .prepare("INSERT INTO consultas (negocio, cliente, pregunta, creado) VALUES (?, ?, ?, ?)")
      .run(negocio, cliente, pregunta, Date.now());
    return Number(r.lastInsertRowid);
  }

  consulta(negocio: string, id: number): Consulta | undefined {
    return this.db
      .prepare("SELECT id, negocio, cliente, pregunta, estado FROM consultas WHERE negocio = ? AND id = ?")
      .get(negocio, id) as Consulta | undefined;
  }

  consultasPendientes(negocio: string): Consulta[] {
    return this.db
      .prepare("SELECT id, negocio, cliente, pregunta, estado FROM consultas WHERE negocio = ? AND estado = 'pendiente' ORDER BY id")
      .all(negocio) as unknown as Consulta[];
  }

  responderConsulta(id: number, respuesta: string): void {
    this.db.prepare("UPDATE consultas SET estado = 'respondida', respuesta = ? WHERE id = ?").run(respuesta, id);
  }

  // ---------- Solicitudes (reservas, citas, pedidos...) ----------
  crearSolicitud(negocio: string, cliente: string, tipo: string, datos: string): number {
    const r = this.db
      .prepare("INSERT INTO solicitudes (negocio, cliente, tipo, datos, creado) VALUES (?, ?, ?, ?, ?)")
      .run(negocio, cliente, tipo, datos, Date.now());
    return Number(r.lastInsertRowid);
  }

  solicitud(negocio: string, id: number): Solicitud | undefined {
    return this.db
      .prepare("SELECT id, cliente, tipo, datos, estado, creado FROM solicitudes WHERE negocio = ? AND id = ?")
      .get(negocio, id) as Solicitud | undefined;
  }

  marcarSolicitud(id: number, estado: "confirmada" | "rechazada"): void {
    this.db.prepare("UPDATE solicitudes SET estado = ? WHERE id = ?").run(estado, id);
  }

  solicitudesPendientes(negocio: string): Solicitud[] {
    return this.db
      .prepare("SELECT id, cliente, tipo, datos, estado, creado FROM solicitudes WHERE negocio = ? AND estado = 'pendiente' ORDER BY id")
      .all(negocio) as unknown as Solicitud[];
  }

  // ---------- Pausa general del agente ----------
  pausado(negocio: string): boolean {
    const f = this.db.prepare("SELECT pausado FROM estado WHERE negocio = ?").get(negocio) as { pausado: number } | undefined;
    return f?.pausado === 1;
  }

  pausar(negocio: string, valor: boolean): void {
    this.db
      .prepare("INSERT INTO estado (negocio, pausado) VALUES (?, ?) ON CONFLICT(negocio) DO UPDATE SET pausado = excluded.pausado")
      .run(negocio, valor ? 1 : 0);
  }

  // ---------- Uso / coste ----------
  sumarUso(negocio: string, entrada: number, salida: number, cache: number): void {
    const dia = new Date().toISOString().slice(0, 10);
    this.db
      .prepare(
        `INSERT INTO uso (negocio, dia, peticiones, entrada, salida, cache) VALUES (?, ?, 1, ?, ?, ?)
         ON CONFLICT(negocio, dia) DO UPDATE SET peticiones = peticiones + 1,
           entrada = entrada + excluded.entrada, salida = salida + excluded.salida, cache = cache + excluded.cache`,
      )
      .run(negocio, dia, entrada, salida, cache);
  }

  resumenDia(negocio: string, desdeMs: number) {
    const q = (sql: string) => (this.db.prepare(sql).get(negocio, desdeMs) as { n: number }).n;
    return {
      conversaciones: q("SELECT COUNT(DISTINCT cliente) AS n FROM mensajes WHERE negocio = ? AND ts >= ? AND rol = 'cliente'"),
      mensajes: q("SELECT COUNT(*) AS n FROM mensajes WHERE negocio = ? AND ts >= ? AND rol = 'cliente'"),
      solicitudes: q("SELECT COUNT(*) AS n FROM solicitudes WHERE negocio = ? AND creado >= ?"),
      consultas: q("SELECT COUNT(*) AS n FROM consultas WHERE negocio = ? AND creado >= ?"),
    };
  }

  limpiarAntiguos(diasHistorial = 90): void {
    const limite = Date.now() - diasHistorial * 86_400_000;
    this.db.prepare("DELETE FROM mensajes WHERE ts < ?").run(limite);
    this.db.prepare("DELETE FROM procesados WHERE ts < ?").run(Date.now() - 7 * 86_400_000);
  }
}
