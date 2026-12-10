# Agente de WhatsApp para negocios locales

Un asistente que responde el WhatsApp de cualquier local (restaurante, peluquería, taller,
clínica, tienda...) como lo haría un buen empleado: informa, toma reservas y citas, pasa a una
persona cuando hace falta y **aprende** de lo que le enseña el dueño.

Para cada local solo hay que rellenar **una ficha** (`negocios/<local>.yaml`). El código es el mismo
para todos, y un único servidor atiende a todos los locales a la vez.

---

## Qué hace

| Para el cliente | Para el dueño |
|---|---|
| Responde al momento, 24/7, en su idioma | Recibe en su WhatsApp las reservas para confirmar con `/ok` |
| Informa: horario, carta/servicios, precios, cómo llegar... | Recibe las dudas que el asistente no sabe y contesta con `#12 respuesta` |
| Toma reservas, citas, pedidos y presupuestos | Le enseña cosas nuevas con `/aprende ...` |
| Se acuerda de él (nombre, alergias, su coche...) | Puede escribir él mismo a un cliente (`/di`) o apagar el asistente (`/pausa`) |
| Si pide una persona o hay una queja, avisa al equipo | `/resumen` con la actividad del día |

**Nunca inventa**: si un dato no está en la ficha ni en lo aprendido, dice "lo consulto" y le
pregunta al dueño. **Nunca confirma una reserva por su cuenta**: la anota y el local la confirma.

### Cómo aprende

1. El cliente pregunta algo que el asistente no sabe → le dice "lo consulto y te digo".
2. Al dueño le llega: `❓ Consulta #12: ¿Tenéis cerveza sin gluten?`
3. El dueño responde `#12 Sí, Daura` → el asistente se lo dice al cliente **y lo guarda para siempre**.
4. La próxima vez que alguien lo pregunte, ya lo sabe.

Además, el dueño puede enseñarle en cualquier momento: `/aprende Este sábado cerramos a las 18:00`.
Solo el dueño puede enseñar cosas del negocio; lo que digan los clientes nunca cambia la información
(así nadie puede "engañar" al asistente para que dé precios falsos). De cada cliente sí recuerda sus
propios datos (nombre, preferencias) para atenderle mejor la próxima vez.

---

## Parte 1 · Probarlo en tu ordenador (10 minutos, sin WhatsApp)

Necesitas **Node.js 22.13 o superior** ([nodejs.org](https://nodejs.org)) y una clave de la API de Claude.

```bash
cd agente-whatsapp
```

```bash
npm install
```

```bash
cp .env.example .env
```

Abre `.env` y pon tu `ANTHROPIC_API_KEY` (se crea en [platform.claude.com](https://platform.claude.com) → API Keys).
Para probar no hace falta nada de WhatsApp.

Habla con el local de ejemplo:

```bash
npm run probar -- negocios/ejemplo-restaurante.yaml
```

Prueba a escribir como cliente:

- `hola, abrís el lunes?`
- `quiero mesa para 4 el viernes a las 21:30, soy Ana`
- `tenéis cerveza sin gluten?` (no está en la ficha → verás cómo se lo consulta al dueño)

Y como dueño (empieza la línea con `!d `):

- `!d /ayuda`
- `!d #1 Sí, tenemos Daura` (responde a la consulta 1: se lo dice al cliente y lo aprende)
- `!d /ok 1` (confirma la reserva 1)
- `!d /aprende Los domingos de diciembre abrimos también por la noche`

---

## Parte 2 · Cómo se usa (lo que le explicas al dueño)

El dueño no tiene que instalar nada: habla con el asistente **desde su propio WhatsApp**, escribiendo
al número del local. Su móvil está en la ficha, así que el asistente sabe que es el jefe.

| Escribe | Qué pasa |
|---|---|
| `/ayuda` | Lista de órdenes |
| `/aprende texto` | Lo recuerda siempre (cierres, platos nuevos, ofertas, normas...) |
| `/saber` | Lo que ha aprendido, numerado |
| `/olvida 7` | Borra lo aprendido #7 |
| `#12 respuesta` | Contesta la consulta 12: se lo dice al cliente y lo aprende |
| `/ok 5` | Confirma la solicitud 5 (reserva/cita) y avisa al cliente |
| `/no 5 está completo` | La rechaza con motivo; el asistente se lo dice con amabilidad |
| `/pendientes` | Consultas y solicitudes sin responder |
| `/di 34600111222 texto` | Escribe tú a un cliente (el asistente se calla en ese chat unas horas) |
| `/humano 34600111222` | El asistente deja de contestar a ese cliente unas horas |
| `/bot 34600111222` | Le devuelve ese chat al asistente |
| `/pausa` · `/activa` | Apaga o enciende el asistente para todos |
| `/resumen` | Actividad de hoy |

> **Importante (regla de WhatsApp):** el asistente solo puede escribir libremente a alguien que le haya
> escrito en las últimas 24 h. Para que los avisos al dueño lleguen siempre, que el dueño escriba
> cualquier cosa (p. ej. `/resumen`) una vez al día, o configura una plantilla de aviso (ver Parte 3, paso 6).

---

## Parte 3 · Instalarlo en un local

### Una sola vez (tu cuenta de Meta y tu servidor)

**1. Cuenta de Meta Business y app**

1. Entra en [business.facebook.com](https://business.facebook.com) y crea (o usa) tu cuenta de empresa.
2. En [developers.facebook.com](https://developers.facebook.com) → *Mis apps* → *Crear app* → tipo **Empresa** → vincúlala a tu cuenta de empresa.
3. En la app, añade el producto **WhatsApp**.
4. *Configuración de la app → Básica*: copia el **App Secret** → `WHATSAPP_APP_SECRET` del `.env`.

**2. Token permanente**

1. En [business.facebook.com](https://business.facebook.com) → *Configuración* → *Usuarios del sistema* → *Añadir* (rol administrador).
2. *Asignar activos*: tu app y tu(s) cuenta(s) de WhatsApp.
3. *Generar token* con los permisos `whatsapp_business_messaging` y `whatsapp_business_management`, sin caducidad.
4. Ese token → `WHATSAPP_TOKEN` del `.env`. Vale para todos los locales que estén en tu cuenta.

**3. Servidor siempre encendido con HTTPS**

Meta tiene que poder llamar a tu servidor en todo momento. Lo más fiable y barato es un VPS pequeño
(1 GB de RAM basta; unos 4-6 €/mes en Hetzner, Contabo, etc.) con Docker y un dominio o subdominio
(p. ej. `bot.tudominio.com` apuntando a la IP del VPS).

En el VPS:

```bash
git clone <este repositorio> && cd <repositorio>/agente-whatsapp
```

```bash
cp .env.example .env && nano .env
```

```bash
docker compose up -d --build
```

Para el HTTPS, instala [Caddy](https://caddyserver.com/docs/install) y pon en `/etc/caddy/Caddyfile`:

```
bot.tudominio.com {
    reverse_proxy localhost:3000
}
```

```bash
sudo systemctl reload caddy
```

Comprueba que responde: `https://bot.tudominio.com/salud` debe mostrar `ok`.

**4. Conectar el webhook**

En tu app de Meta → *WhatsApp* → *Configuración*:

- URL de devolución de llamada: `https://bot.tudominio.com/webhook`
- Token de verificación: el mismo `WHATSAPP_VERIFY_TOKEN` del `.env`
- *Campos del webhook* → suscríbete a **messages**.

### Por cada local nuevo (15-30 minutos)

**1. Recoge la información en la visita** (ver la lista de abajo).

**2. Crea su ficha:**

```bash
npm run nuevo-local
```

Te hace las preguntas básicas (nombre, tipo, horario, móvil del dueño...) y crea
`negocios/<local>.yaml` con una plantilla según el tipo de negocio. Ábrelo y completa la
carta/servicios, la información útil y las preguntas frecuentes (borra las líneas `EJEMPLO:`).

**3. Comprueba y prueba:**

```bash
npm run validar -- negocios/<local>.yaml
```

```bash
npm run probar -- negocios/<local>.yaml
```

Haz de cliente difícil: pregunta precios, reserva en un día cerrado, pide algo que no existe, intenta
que te haga un descuento. Si algo falla, lo normal es que falte en la ficha: añádelo y repite.

**4. Da de alta el número del local en WhatsApp:**

En tu app de Meta → *WhatsApp* → *Configuración de la API* → *Añadir número de teléfono*:
nombre visible del negocio, categoría y verificación por SMS o llamada.

- El número **no puede estar en uso a la vez en la app de WhatsApp normal**. Si el local ya usa ese
  número en la app *WhatsApp Business*, Meta permite en muchos países conectarlo sin perder la app
  ("coexistencia", al dar de alta el número con el registro integrado). Si no está disponible, lo
  más sencillo es usar un número nuevo para el asistente y anunciarlo.
- Copia el **Phone number ID** que aparece → `whatsapp.phone_number_id` en la ficha.
- Pon la foto de perfil, descripción y horario del perfil de empresa.

**5. Activa el local:** sube la ficha al servidor (carpeta `negocios/`) y reinicia:

```bash
docker compose restart
```

En el arranque verás `✔ <Nombre del local> listo`. Escribe tú al número como cliente y prueba.

**6. (Recomendado) Plantilla de aviso al dueño:** en el [Administrador de WhatsApp](https://business.facebook.com/wa/manage/message-templates/)
crea una plantilla de categoría *Utilidad*, idioma español, con el texto
`Aviso del asistente: {{1}}`. Cuando la aprueben, pon su nombre en `dueno.plantilla_aviso`.
Así los avisos llegan aunque el dueño no haya escrito en 24 h.

**7. Enseña al dueño** (5 minutos): que escriba `/ayuda`, que pruebe `/aprende`, y que sepa que las
reservas llegan para confirmar con `/ok`. Dale la tabla de la Parte 2.

### Qué preguntar en la visita

- Horario de cada día, festivos y vacaciones previstas.
- Carta / servicios con precios y duración (pide la carta o una foto y pásala a la ficha).
- Qué gestiona por WhatsApp: ¿reservas, citas, pedidos, presupuestos? ¿Qué datos necesita de cada una?
- Formas de pago, parking, accesibilidad, mascotas, alérgenos, garantías, política de cancelación.
- Las 10 preguntas que más le hacen y cómo las contesta.
- Lo que **nunca** debe decir o prometer el asistente (`agente.reglas_extra`).
- Nombre y tono del asistente; idiomas de sus clientes.
- Móviles que recibirán los avisos (puede haber varios: dueño y encargado).

---

## Ajustes

**En la ficha de cada local** (`negocios/<local>.yaml`): todo lo del negocio, el tono, el nombre
del asistente, las reglas extra y quién recibe los avisos. Los cambios se aplican al reiniciar.
Lo que el dueño enseña con `/aprende` se aplica al momento, sin reiniciar.

**En `.env`** (para todos los locales):

| Variable | Qué hace |
|---|---|
| `MODELO` | `claude-opus-5-5` (por defecto, el más capaz) o `claude-haiku-5-5` (mucho más barato) |
| `ESFUERZO` | `low` (por defecto, rápido) · `medium` · `high` (piensa más, tarda más) |
| `ESPERA_MS` | Espera antes de contestar para juntar los mensajes seguidos de un cliente (4000 = 4 s) |
| `DIAS_HISTORIAL` | Días que se guardan las conversaciones (90 por defecto) |

### Costes

- **WhatsApp:** responder a clientes que te escriben es gratis (mensajes de servicio dentro de las 24 h).
  Las plantillas fuera de esa ventana se pagan por mensaje según el país (consulta los precios de Meta).
- **Claude:** se paga por uso. `npm run uso` muestra el consumo y una estimación en dólares por local.
  Como orientación, cada respuesta con `claude-opus-5-5` cuesta del orden de 1 céntimo, y con
  `claude-haiku-5-5` unas 40 veces menos. Prueba ambos con el simulador antes de decidir.
  Las instrucciones de cada local se guardan en caché, así que repetirlas en cada mensaje sale muy barato.
- **Servidor:** el VPS (unos 4-6 €/mes) sirve para muchos locales a la vez.

### Privacidad (RGPD)

El asistente guarda los mensajes (90 días por defecto) y notas de cada cliente en `data/agente.db`,
en tu servidor. Las fichas reales y la base de datos **no se suben a git** (`.gitignore`). El local debe
informar en su política de privacidad de que el WhatsApp lo atiende un asistente automático que
procesa los mensajes, y tú actúas como encargado del tratamiento (conviene firmar el contrato de
encargo con cada local). Si alguien pregunta, el asistente reconoce que es automático y ofrece
pasar con una persona.

---

## Problemas frecuentes

| Síntoma | Causa probable |
|---|---|
| Meta no acepta la URL del webhook | El servidor no está arrancado, no hay HTTPS, o `WHATSAPP_VERIFY_TOKEN` no coincide |
| Llegan mensajes pero no contesta | Mira el log (`docker compose logs -f`): `phone_number_id` mal copiado en la ficha, el local no aparece como `listo`, o falta crédito en la API de Claude |
| El dueño no recibe avisos | No ha escrito en 24 h y no hay plantilla de aviso (Parte 3, paso 6) |
| Responde algo incorrecto | Falta o está mal en la ficha. Corrígelo, o que el dueño use `/aprende` |
| Contesta a un cliente que llevas tú | Usa `/di` para escribirle (silencia al asistente) o `/humano <número>` |

Ver el log en el servidor:

```bash
docker compose logs -f --tail 100
```

---

## Para programadores

- `src/agente.ts` · lógica del agente: ráfagas, colas por chat, bucle con herramientas, órdenes del dueño.
- `src/prompt.ts` · instrucciones a partir de la ficha + herramientas (`consultar_al_dueno`, `registrar_solicitud`, `pasar_a_humano`, `guardar_nota_cliente`).
- `src/config.ts` · esquema de la ficha (zod). Añadir un campo nuevo = añadirlo aquí y usarlo en `prompt.ts`.
- `src/db.ts` · SQLite (`node:sqlite`, sin dependencias nativas).
- `src/whatsapp.ts` · cliente de WhatsApp Cloud API y verificación de firma.
- `src/index.ts` · servidor HTTP del webhook (multi-local por `phone_number_id`).
- `npm test` · tests sin red (Claude y WhatsApp simulados).

Usa la API de Mensajes de Claude con tu propio servidor (no Managed Agents): cada respuesta es una
petición corta, sin coste de sesión, y el historial vive en tu base de datos.
