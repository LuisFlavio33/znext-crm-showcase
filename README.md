# ZNEXT CRM: extractos de código (showcase)

> Extractos de solo lectura de un CRM multiempresa con WhatsApp, Instagram, correo e IA. **No compilan por sí solos**: son una selección de archivos con sus pruebas, pensada para revisar cómo escribo y pruebo código, no para ejecutarlo.

[Español](#español) · [English](#english)

## Español

### Qué es ZNEXT CRM y para quién es

ZNEXT CRM es un CRM de atención al cliente **multiempresa** (cada empresa es una instalación lógica aislada) para equipos que atienden por WhatsApp y otros canales. Está pensado para pequeñas y medianas empresas y para revendedores que quieren ofrecer el producto a varias empresas desde una sola instalación, con licenciamiento propio.

El producto cubre el camino completo desde el canal hasta el tablero: canales, cola de atención, CRM (contactos, embudo, tareas, agenda), campañas, automatización, copiloto de IA e informes.

Este repositorio **no es el producto**: es un recorte de unos 25 archivos (22 de backend, 3 de frontend, con sus pruebas) elegidos porque muestran decisiones de ingeniería concretas.

![Tablero de ZNEXT con la nube de partículas y los indicadores de atención (datos de demostración ficticios)](docs/img/dashboard.png)

![Cola de atención con conversaciones de WhatsApp (datos de demostración ficticios)](docs/img/atencion.png)

*Capturas de un entorno de demostración con empresas, personas y conversaciones ficticias.*

### Funcionalidades del producto

- Multiempresa con roles, permisos, auditoría y licencias firmadas con Ed25519.
- Canales: WhatsApp (Baileys, Cloud API oficial, 360dialog, Gupshup y proveedores HTTP no oficiales), WebChat, Telegram, correo IMAP/SMTP, Gmail, SMS, Instagram y Messenger.
- Cola de atención con reglas de distribución, pausas, protocolos, evaluación y transferencia.
- Flujos de chatbot visuales, integraciones externas (Typebot, n8n, Dify, Dialogflow, webhooks firmados) y agentes de IA con base de conocimiento, acciones en el CRM y herramientas (MCP).
- Copiloto de IA: sugerencia de respuesta, sentimiento, traducción, resumen, texto de campaña y generador de modelos de correo.
- CRM: contactos, etiquetas, embudo de oportunidades, kanban, tareas y agenda.
- Campañas, envíos en masa, mensajes programados, cumpleaños y correo marketing.
- Agendamiento público con página de reservas por empresa.
- Costos de la API oficial de WhatsApp estimados por atendente, campaña y atención.
- Tablero, informes (CSV, XLSX, PDF), créditos de IA de plataforma y agente de voz.

### Stack tecnológico

| Capa | Tecnología |
|---|---|
| Backend | Node 22, TypeScript 5, Express, Sequelize 6, BullMQ, Socket.IO |
| Datos | PostgreSQL 17, Redis |
| Frontend | Next.js 15, React 19, Tailwind v4, next-intl (pt-BR, es, en) |
| Correo y PDF | nodemailer, imapflow, mailparser, htmlparser2, pdfkit |
| IA | cliente único compatible con OpenAI (cubre varios proveedores) y cliente MCP propio |
| Pruebas | Vitest, Testcontainers, Playwright, servidores falsos de cada canal y proveedor de IA |
| Monorepo | pnpm workspaces |

### Arquitectura

```mermaid
flowchart LR
  subgraph Canales["Canales"]
    WA["WhatsApp: Baileys, Cloud API, 360dialog, Gupshup"]
    SOC["Instagram y Messenger"]
    OTR["Telegram, correo, Gmail, WebChat"]
  end
  Canales -->|"eventos normalizados"| CM["ChannelManager y registro de proveedores"]
  CM --> Q[("Redis y BullMQ")]
  Q --> API["API Express y workers"]
  API <--> PG[("PostgreSQL")]
  API <-->|"tiempo real"| WS["Socket.IO"]
  WS --> FE["Panel Next.js"]
  PUB["Portal público de reservas"] --> API
  API --> IA["Cliente de IA compatible con OpenAI"]
  META["Webhooks de Meta"] -->|"firma HMAC verificada"| API
```

### Qué se muestra: archivo, qué demuestra, por qué importa

Las rutas siguen la estructura del repositorio real: `src/backend` equivale a `apps/backend` y `src/frontend` a `apps/frontend`.

| Archivo | Qué demuestra | Por qué importa |
|---|---|---|
| `src/backend/src/services/BookingServices/engine.ts` | Motor puro de horarios libres: sin base de datos, sin Redis y sin reloj propio; zona horaria de la página con `Intl`, horario de verano (hora inexistente, hora repetida), colchones y topes diarios | Lógica difícil de acertar (zonas horarias) aislada y comprobable; la prueba fuerza `TZ=Pacific/Auckland` para demostrar que no depende del proceso |
| `src/backend/src/services/BookingServices/book.ts` | Reserva pública transaccional: bloqueos consultivos de PostgreSQL en orden fijo, `lock_timeout` con respuesta 503, recuento dentro de la transacción, savepoint ante índice único | Evita doble reserva bajo concurrencia sin colgar el pool de conexiones; el servidor nunca confía en el `startAt` del visitante |
| `src/backend/src/services/BookingServices/protection.ts` | Límites por IP con contadores atómicos en Redis, agrupación de IPv6 por /64, token de apertura firmado con HMAC y comparación en tiempo constante, tope de mensajes que falla cerrado | Defensa de un endpoint público sin login ni captcha; Redis caído no tumba la página |
| `src/backend/test/booking/*.test.ts` | Pruebas de integración del motor, de la reserva y de las protecciones (carrera por el último horario, cambio de horario de verano en Nueva York y Lisboa, IPv6) | Muestra cómo se prueban la concurrencia y los casos límite |
| `src/backend/src/services/CopilotServices/emailPrompts.ts` | Prompts de sistema propios de la herramienta en pt-BR, es y en (tres textos, no uno con el idioma cambiado); los datos del usuario viajan entre marcadores y nunca como órdenes | Diseño de IA con defensa en profundidad contra la inyección de prompts |
| `src/backend/src/services/CopilotServices/emailTemplateRequest.ts` | Validación del pedido al generador de modelos: imágenes solo de la galería de la empresa, direcciones solo las permitidas, límites de tamaño, sin llamar a la IA | La lista de direcciones e imágenes la impone el servidor, no el modelo |
| `src/backend/src/services/EmailServices/htmlSanitizer.ts` | Saneador de HTML por lista de permitidos sobre `htmlparser2` (nunca expresiones regulares sobre el documento), idempotente, con tope de anidamiento y control de CSS | Seguridad del HTML que se envía por correo y se previsualiza |
| `src/backend/test/copilot/*.test.ts`, `src/backend/test/email/sanitizer.test.ts` | Tabla de entradas hostiles del saneador, inyección de prompts y validación del pedido | Las pruebas de seguridad son parte del diseño |
| `src/backend/src/channels/types.ts`, `registry.ts`, `capabilities.ts` | Abstracción de canales: `ChannelProvider`, eventos normalizados, registro de tipos y tabla única de capacidades | Un solo contrato para más de quince tipos de canal; el panel esconde lo que cada canal no hace |
| `src/backend/test/channels/registry.*.test.ts` | Contrato del registro y de las capacidades de los canales oficiales de WhatsApp y de Instagram y Messenger | Garantiza que API, panel y worker leen la misma tabla |
| `src/backend/src/services/MetaServices/signature.ts` | Verificación de `X-Hub-Signature-256` (HMAC-SHA256 sobre el cuerpo bruto, `timingSafeEqual`) y detección de rotación del secreto de la app (3 fallos en 10 minutos generan un solo aviso) | Seguridad de webhooks de terceros y operación: avisar a la empresa cuando cambia el secreto |
| `src/backend/test/services/MetaServices/signature.test.ts` | Casos de firma válida y de cada formato inválido | Seguridad probada caso por caso |
| `src/backend/src/services/MetaCostServices/breakdown.ts` | Estimación de costo de la API oficial por atendente, campaña y atención, con SQL agregado, sin mezclar monedas y con aislamiento por empresa al nombrar filas | Datos de dinero con reglas claras: el valor es una estimación y la pantalla lo dice |
| `src/backend/test/metaCost/breakdown.test.ts` | Pruebas del desglose con avisos entregados, gratuitos y sin precio | Cálculo financiero verificado |
| `src/frontend/src/components/booking-portal/booking-calendar.tsx` | Calendario accesible (`role="grid"`) con teclado completo (flechas, Inicio, Fin, RePág, AvPág), foco sin cambiar de parada, etiquetas por idioma | Accesibilidad real en un componente de interfaz |
| `src/frontend/src/lib/booking/portal-time.ts` | Fechas y horas siempre en la zona horaria de la página, formateadores con caché, tolerancia a zonas desconocidas | La reserva vale en el reloj de la empresa, no en el del navegador |
| `src/frontend/test/booking-calendar.test.tsx` | Teclado, etiquetas en tres idiomas, día sin horarios y mes vacío | Pruebas de componente orientadas a comportamiento |

Más detalle en [`docs/decisiones-tecnicas.md`](docs/decisiones-tecnicas.md).

### Cómo leer este repositorio

- Son **extractos de solo lectura**. No hay `package.json`, ni modelos, ni configuración, ni datos: los `import` hacia otros archivos del producto no se resuelven.
- Los comentarios y los textos de las pruebas están en portugués de Brasil, el idioma de trabajo del producto; las interfaces y la documentación pública están en pt-BR, es y en.
- Los nombres, teléfonos y direcciones de las pruebas son ficticios (`example.com`, `*.test`, números sintéticos).
- El repositorio completo es software propietario y no se publica. En la última medición registrada (19/12/2026) tenía más de 3.700 pruebas de backend y más de 1.500 de frontend.

### Qué es trabajo original y qué es base de terceros

El proyecto arrancó sobre la base de código abierto **izing / izing-pro** (licencia MIT), que se importó en el primer commit y se actualizó a Node 22, TypeScript 5 y Sequelize 6. Todo lo que muestra este repositorio es trabajo original posterior, creado en commits propios de cada módulo:

- Agendamiento público (módulo 10B).
- Copiloto de correo con IA y saneador de HTML (módulo 6E).
- Abstracción de canales, WhatsApp oficial, Instagram y Messenger (módulos 3, 4A y 4C).
- Verificación de firma de Meta y costos de Meta.
- Portal de reservas del frontend.

Crédito a la base: izing.open.io / izing-pro, `Copyright (c) 2022 Lumardyelson Durans`, licencia MIT.

### Autor

[LuisFlavio33](https://github.com/LuisFlavio33)

### Licencia

Todos los derechos reservados. El código se publica solo para consulta y evaluación; ver [`LICENSE`](LICENSE).

---

## English

### What ZNEXT CRM is and who it is for

ZNEXT CRM is a **multi-tenant** customer-service CRM (each company is an isolated logical installation) for teams that answer customers over WhatsApp and other channels. It targets small and medium businesses and resellers who want to offer the product to several companies from one installation, with its own licensing.

The product covers the whole path from channel to dashboard: channels, service queue, CRM (contacts, pipeline, tasks, agenda), campaigns, automation, AI copilot and reports.

This repository **is not the product**: it is a cut of about 25 files (22 backend, 3 frontend, with their tests) chosen because they show concrete engineering decisions.

![ZNEXT dashboard with the particle cloud and service indicators (fictional demo data)](docs/img/dashboard.png)

![Service queue with WhatsApp conversations (fictional demo data)](docs/img/atencion.png)

*Screenshots of a demo environment with fictional companies, people and conversations.*

### Product features

- Multi-tenant with roles, permissions, audit trail and Ed25519-signed licenses.
- Channels: WhatsApp (Baileys, official Cloud API, 360dialog, Gupshup and unofficial HTTP providers), WebChat, Telegram, IMAP/SMTP email, Gmail, SMS, Instagram and Messenger.
- Service queue with distribution rules, pauses, protocols, ratings and transfers.
- Visual chatbot flows, external integrations (Typebot, n8n, Dify, Dialogflow, signed webhooks) and AI agents with a knowledge base, CRM actions and tools (MCP).
- AI copilot: reply suggestion, sentiment, translation, summary, campaign text and an email template generator.
- CRM: contacts, tags, opportunity pipeline, kanban, tasks and agenda.
- Campaigns, bulk sends, scheduled messages, birthdays and email marketing.
- Public booking with a per-company reservation page.
- Official WhatsApp API costs estimated per agent, campaign and conversation.
- Dashboard, reports (CSV, XLSX, PDF), platform AI credits and a voice agent.

### Tech stack

| Layer | Technology |
|---|---|
| Backend | Node 22, TypeScript 5, Express, Sequelize 6, BullMQ, Socket.IO |
| Data | PostgreSQL 17, Redis |
| Frontend | Next.js 15, React 19, Tailwind v4, next-intl (pt-BR, es, en) |
| Email and PDF | nodemailer, imapflow, mailparser, htmlparser2, pdfkit |
| AI | one OpenAI-compatible client (covers several providers) and an in-house MCP client |
| Testing | Vitest, Testcontainers, Playwright, fake servers for every channel and AI provider |
| Monorepo | pnpm workspaces |

### Architecture

```mermaid
flowchart LR
  subgraph Channels["Channels"]
    WA["WhatsApp: Baileys, Cloud API, 360dialog, Gupshup"]
    SOC["Instagram and Messenger"]
    OTH["Telegram, email, Gmail, WebChat"]
  end
  Channels -->|"normalized events"| CM["ChannelManager and provider registry"]
  CM --> Q[("Redis and BullMQ")]
  Q --> API["Express API and workers"]
  API <--> PG[("PostgreSQL")]
  API <-->|"real time"| WS["Socket.IO"]
  WS --> FE["Next.js panel"]
  PUB["Public booking portal"] --> API
  API --> AI["OpenAI-compatible AI client"]
  META["Meta webhooks"] -->|"HMAC signature verified"| API
```

### What is shown: file, what it demonstrates, why it matters

Paths follow the real repository layout: `src/backend` maps to `apps/backend` and `src/frontend` to `apps/frontend`.

| File | What it demonstrates | Why it matters |
|---|---|---|
| `src/backend/src/services/BookingServices/engine.ts` | Pure free-slot engine: no database, no Redis, no clock of its own; page time zone through `Intl`, daylight saving rules (non-existent hour, repeated hour), buffers and daily caps | Hard time-zone logic isolated and testable; the test forces `TZ=Pacific/Auckland` to prove it does not depend on the process |
| `src/backend/src/services/BookingServices/book.ts` | Transactional public booking: PostgreSQL advisory locks in a fixed order, `lock_timeout` answered with a 503, recount inside the transaction, savepoint on unique-index conflicts | Prevents double booking under concurrency without starving the connection pool; the server never trusts the visitor's `startAt` |
| `src/backend/src/services/BookingServices/protection.ts` | Per-IP limits with atomic Redis counters, IPv6 grouping by /64, HMAC-signed open token with constant-time comparison, message budget that fails closed | Defends a public endpoint with no login and no captcha; a Redis outage does not take the page down |
| `src/backend/test/booking/*.test.ts` | Integration tests for the engine, the booking and the protections (race for the last slot, daylight saving changes in New York and Lisbon, IPv6) | Shows how concurrency and edge cases are tested |
| `src/backend/src/services/CopilotServices/emailPrompts.ts` | Tool-specific system prompts in pt-BR, es and en (three texts, not one with the language swapped); user data travels between markers and is never treated as orders | Defense-in-depth AI design against prompt injection |
| `src/backend/src/services/CopilotServices/emailTemplateRequest.ts` | Request validation for the template generator: images only from the company gallery, only allowed addresses, size limits, no AI call | The server, not the model, enforces the address and image lists |
| `src/backend/src/services/EmailServices/htmlSanitizer.ts` | Allow-list HTML sanitizer on top of `htmlparser2` (never regular expressions over the document), idempotent, with a nesting cap and CSS checks | Safety of the HTML that is sent by email and previewed |
| `src/backend/test/copilot/*.test.ts`, `src/backend/test/email/sanitizer.test.ts` | Hostile-input table for the sanitizer, prompt injection and request validation | Security tests are part of the design |
| `src/backend/src/channels/types.ts`, `registry.ts`, `capabilities.ts` | Channel abstraction: `ChannelProvider`, normalized events, type registry and a single capability table | One contract for more than fifteen channel types; the panel hides what a channel cannot do |
| `src/backend/test/channels/registry.*.test.ts` | Registry and capability contract for the official WhatsApp channels and for Instagram and Messenger | Guarantees that API, panel and worker read the same table |
| `src/backend/src/services/MetaServices/signature.ts` | `X-Hub-Signature-256` verification (HMAC-SHA256 over the raw body, `timingSafeEqual`) and app-secret rotation detection (3 failures in 10 minutes raise a single notice) | Third-party webhook security and operations: tell the company when the secret changes |
| `src/backend/test/services/MetaServices/signature.test.ts` | Valid signature and every invalid format | Security tested case by case |
| `src/backend/src/services/MetaCostServices/breakdown.ts` | Official-API cost estimate per agent, campaign and conversation, with aggregated SQL, no currency mixing and per-tenant isolation when naming rows | Money data with clear rules: the value is an estimate and the screen says so |
| `src/backend/test/metaCost/breakdown.test.ts` | Breakdown tests with delivered, free and unpriced notices | Verified financial calculation |
| `src/frontend/src/components/booking-portal/booking-calendar.tsx` | Accessible calendar (`role="grid"`) with full keyboard support (arrows, Home, End, PageUp, PageDown), a single Tab stop, per-language labels | Real accessibility in a UI component |
| `src/frontend/src/lib/booking/portal-time.ts` | Dates and times always in the page's time zone, cached formatters, tolerance for unknown zones | A booking is valid on the company's clock, not the browser's |
| `src/frontend/test/booking-calendar.test.tsx` | Keyboard, labels in three languages, day without slots and empty month | Behavior-oriented component tests |

More detail in [`docs/decisiones-tecnicas.md`](docs/decisiones-tecnicas.md) (Spanish).

### How to read this repository

- These are **read-only excerpts**. There is no `package.json`, no models, no configuration and no data: imports to other product files do not resolve.
- Comments and test descriptions are in Brazilian Portuguese, the product's working language; interfaces and public documentation are in pt-BR, es and en.
- Names, phones and addresses in tests are fictional (`example.com`, `*.test`, synthetic numbers).
- The full repository is proprietary software and is not published. At the last recorded measurement (2026-12-19) it had more than 3,700 backend tests and more than 1,500 frontend tests.

### What is original work and what is third-party base

The project started from the open-source **izing / izing-pro** codebase (MIT license), imported in the first commit and upgraded to Node 22, TypeScript 5 and Sequelize 6. Everything shown in this repository is later original work, created in dedicated per-module commits:

- Public booking (module 10B).
- AI email copilot and HTML sanitizer (module 6E).
- Channel abstraction, official WhatsApp, Instagram and Messenger (modules 3, 4A and 4C).
- Meta signature verification and Meta costs.
- Booking portal on the frontend.

Credit to the base: izing.open.io / izing-pro, `Copyright (c) 2022 Lumardyelson Durans`, MIT license.

### Author

[LuisFlavio33](https://github.com/LuisFlavio33)

### License

All rights reserved. The code is published for viewing and evaluation only; see [`LICENSE`](LICENSE).
