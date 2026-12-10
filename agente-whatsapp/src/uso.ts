/**
 * Consumo de Claude por local y día (para controlar costes).
 *   npm run uso             → últimos 30 días
 *   npm run uso -- 7        → últimos 7 días
 */
import { DatabaseSync } from "node:sqlite";

const dias = Number(process.argv[2] || 30);
const db = new DatabaseSync(process.env.DATOS || "data/agente.db", { readOnly: true });
const desde = new Date(Date.now() - dias * 86_400_000).toISOString().slice(0, 10);
const filas = db
  .prepare(
    `SELECT negocio, SUM(peticiones) AS peticiones, SUM(entrada) AS entrada, SUM(salida) AS salida, SUM(cache) AS cache
     FROM uso WHERE dia >= ? GROUP BY negocio ORDER BY negocio`,
  )
  .all(desde) as { negocio: string; peticiones: number; entrada: number; salida: number; cache: number }[];

// Precios por millón de tokens (USD). Revísalos en https://claude.com/pricing
const PRECIOS: Record<string, { entrada: number; salida: number; cache: number }> = {
  "claude-opus-5-5": { entrada: 4, salida: 20, cache: 0.2 },
  "claude-sonnet-5-5": { entrada: 2, salida: 10, cache: 0.1 },
  "claude-haiku-5-5": { entrada: 0.1, salida: 0.5, cache: 0.01 },
};
const modelo = process.env.MODELO || "claude-opus-5-5";
const p = PRECIOS[modelo];

console.log(`Consumo desde ${desde} (modelo actual: ${modelo})\n`);
for (const f of filas) {
  const coste = p ? (f.entrada * p.entrada + f.salida * p.salida + f.cache * p.cache) / 1e6 : NaN;
  console.log(
    `${f.negocio.padEnd(24)} ${String(f.peticiones).padStart(6)} llamadas · entrada ${f.entrada} · caché ${f.cache} · salida ${f.salida}` +
      (p ? ` · ≈ ${coste.toFixed(2)} $` : ""),
  );
}
if (!filas.length) console.log("Sin datos todavía.");
