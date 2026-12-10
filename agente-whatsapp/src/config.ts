/**
 * Ficha de cada negocio. Es lo ÚNICO que hay que rellenar al instalar el agente en un local.
 * Un archivo YAML por local en `negocios/<id>.yaml`. Se valida con zod al arrancar.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { z } from "zod";

const texto = z.string().trim().min(1);

const DIAS = ["lunes", "martes", "miercoles", "jueves", "viernes", "sabado", "domingo"] as const;
export type Dia = (typeof DIAS)[number];

const ItemCatalogo = z.object({
  nombre: texto,
  precio: z.union([z.number(), z.string()]).optional(),
  descripcion: z.string().optional(),
  duracion: z.string().optional(), // útil en peluquerías, clínicas, talleres
});

export const NegocioSchema = z.object({
  id: z
    .string()
    .regex(/^[a-z0-9-]+$/, "solo minúsculas, números y guiones")
    .describe("Identificador interno, p. ej. bar-pepe"),
  activo: z.boolean().default(true),

  negocio: z.object({
    nombre: texto,
    tipo: texto.describe("restaurante, peluquería, taller, clínica, tienda..."),
    descripcion: z.string().default(""),
    direccion: z.string().default(""),
    como_llegar: z.string().default(""),
    telefono: z.string().default(""),
    web: z.string().default(""),
    redes: z.record(z.string(), z.string()).default({}),
    zona_horaria: z.string().default("Europe/Madrid"),
  }),

  /** Horario: "13:00-16:00, 20:00-23:30" o "cerrado". */
  horario: z.partialRecord(z.enum(DIAS), z.string()).default({}),
  festivos_y_cierres: z.array(z.string()).default([]),

  /** Carta, servicios, tarifas... agrupado por categorías libres. */
  catalogo: z.record(z.string(), z.array(ItemCatalogo)).default({}),

  /** Lo que hay que saber: pagos, reservas, parking, mascotas, alérgenos, garantías, etc. */
  informacion: z.array(z.string()).default([]),
  preguntas_frecuentes: z.array(z.object({ pregunta: texto, respuesta: texto })).default([]),

  /** Qué puede gestionar el agente. Solo toma nota y avisa: el dueño confirma. */
  solicitudes: z
    .object({
      tipos: z.array(z.string()).default(["reserva"]),
      datos_necesarios: z.array(z.string()).default(["nombre", "día", "hora"]),
      instrucciones: z.string().default(""),
    })
    .default({ tipos: ["reserva"], datos_necesarios: ["nombre", "día", "hora"], instrucciones: "" }),

  agente: z
    .object({
      nombre: z.string().default(""), // p. ej. "Lucía", vacío = habla como "el equipo de <negocio>"
      tono: z.string().default("cercano y profesional, frases cortas, como un buen empleado por WhatsApp"),
      idiomas: z.array(z.string()).default(["español"]),
      emojis: z.boolean().default(true),
      reglas_extra: z.array(z.string()).default([]),
      /** Mensaje si el agente está en pausa (fuera de servicio). Vacío = no responder nada. */
      mensaje_en_pausa: z.string().default(""),
    })
    .default({
      nombre: "",
      tono: "cercano y profesional, frases cortas, como un buen empleado por WhatsApp",
      idiomas: ["español"],
      emojis: true,
      reglas_extra: [],
      mensaje_en_pausa: "",
    }),

  dueno: z.object({
    /** Números (formato internacional sin +, p. ej. 34600111222) que pueden dar órdenes y reciben avisos. */
    telefonos: z.array(z.string().regex(/^\d{8,15}$/, "formato 34600111222")).min(1),
    /** Horas que el agente queda en silencio en un chat cuando un humano lo toma. */
    horas_silencio_al_intervenir: z.number().positive().default(12),
    /** Plantilla aprobada en Meta para avisarle fuera de la ventana de 24 h (opcional). */
    plantilla_aviso: z.string().default(""),
    plantilla_idioma: z.string().default("es"),
  }),

  whatsapp: z.object({
    phone_number_id: z.string().regex(/^\d+$/, "el Phone number ID de Meta (solo números)"),
    /** Nombre de la variable de entorno con el token de acceso de este local. */
    token_env: z.string().default("WHATSAPP_TOKEN"),
  }),
});

export type Negocio = z.infer<typeof NegocioSchema>;
export { DIAS };

export function cargarNegocio(archivo: string): Negocio {
  const crudo = parse(readFileSync(archivo, "utf8"));
  const res = NegocioSchema.safeParse(crudo);
  if (!res.success) {
    const errores = res.error.issues.map((i) => `  - ${i.path.join(".") || "(raíz)"}: ${i.message}`).join("\n");
    throw new Error(`La ficha ${path.basename(archivo)} tiene errores:\n${errores}`);
  }
  return res.data;
}

export function cargarNegocios(carpeta: string): Negocio[] {
  const archivos = readdirSync(carpeta).filter((f) => /\.ya?ml$/.test(f) && !f.startsWith("ejemplo-"));
  const negocios = archivos.map((f) => cargarNegocio(path.join(carpeta, f))).filter((n) => n.activo);
  const ids = new Set<string>();
  const numeros = new Set<string>();
  for (const n of negocios) {
    if (ids.has(n.id)) throw new Error(`id repetido: ${n.id}`);
    if (numeros.has(n.whatsapp.phone_number_id)) throw new Error(`phone_number_id repetido en ${n.id}`);
    ids.add(n.id);
    numeros.add(n.whatsapp.phone_number_id);
  }
  return negocios;
}
