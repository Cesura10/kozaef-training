import type { OpcionesAgente } from "./agente.js";

export function opcionesDesdeEntorno(): OpcionesAgente {
  const esfuerzo = (process.env.ESFUERZO || "low") as OpcionesAgente["esfuerzo"];
  if (!["low", "medium", "high"].includes(esfuerzo)) throw new Error("ESFUERZO debe ser low, medium o high");
  return {
    modelo: process.env.MODELO || "claude-opus-5-5",
    esfuerzo,
    esperaMs: Number(process.env.ESPERA_MS ?? 4000),
  };
}
