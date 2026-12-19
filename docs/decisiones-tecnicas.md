# Decisiones técnicas

Resumen de las decisiones de ingeniería detrás de los archivos de este repositorio. Está adaptado de los documentos de decisiones del proyecto original (agendamiento público, copiloto de correo con IA, canales y costos de Meta), en versión recortada y sin detalles internos. Los nombres de módulo (10B, 6E, 4A, 4C) son los del proyecto.

Cada decisión sigue el mismo esquema: qué se decidió, por qué y qué costaría cambiarla.

## 1. Agendamiento público (módulo 10B)

Una página pública donde cualquier visitante, sin login, reserva un horario. El diseño parte de que el visitante no es de fiar y de que el sistema debe seguir funcionando aunque falle una pieza de infraestructura.

### El motor de horarios es una función pura

`engine.ts` no toca la base de datos, Redis ni el reloj: el instante actual entra por parámetro. Así se prueba con fechas fijas y sin simular nada.

- **Zona horaria de la página, nunca la del proceso.** Se lee con `Intl`. La prueba fija `process.env.TZ = "Pacific/Auckland"` a propósito: si el motor dependiera del proceso, fallaría.
- **Horario de verano.** Los inicios avanzan en hora de pared y la duración en minutos reales. Una hora que no existe no se ofrece; una hora repetida vale la primera ocurrencia; si el fin de una franja cae en el "agujero", vale el final del agujero. Las pruebas usan las fechas de cambio de Nueva York y de Lisboa, y São Paulo como control, porque en cada zona cambia en fechas distintas.
- **Reglas sencillas y explícitas.** Una excepción por fecha sustituye al horario semanal; si hay varias excepciones, "cerrado" gana; una fila ilegible se descarta y nunca se interpreta como "todo el día". Una franja no cruza la medianoche.
- **`firstOnly`.** Para pintar el calendario solo hace falta saber si un día tiene al menos un horario, así que la búsqueda se detiene en el primero.

### La reserva se recalcula dentro de la transacción

`book.ts` no confía en el `startAt` que llega: refaz el cálculo después de tomar los bloqueos y solo entonces escribe.

- **Dos bloqueos consultivos, siempre en el mismo orden.** Primero el de la página (el tope diario y el límite por teléfono cuentan la página entera) y después el del servicio. Un orden fijo evita los interbloqueos.
- **`lock_timeout` de 3 s.** Sin límite, cada petición que espera un bloqueo retiene una conexión del pool (5 por defecto) y unas pocas bastan para detener toda la instalación. Al vencer, la respuesta es `503 ERR_BOOKING_BUSY` ("inténtalo de nuevo") y el portal conserva el horario elegido.
- **Rechazo temprano sin bloqueo.** Antes de abrir la transacción se comprueban contacto, duplicado y horario; lo que ya está ocupado se rechaza al instante con un 409. La comprobación que vale es la de dentro de la transacción.
- **Savepoint ante el índice único.** Crear el contacto puede chocar con otra reserva simultánea del mismo teléfono; ese choque no puede abortar la transacción entera, así que se aísla en un savepoint y se reutiliza el contacto ganador.
- **Errores que no filtran información.** Un horario fuera de la lista, uno lleno, un contacto bloqueado o un contacto de grupo devuelven exactamente el mismo error. El cuerpo de error nunca incluye texto de la base de datos, teléfono ni token.
- **Riesgos aceptados y documentados.** El teléfono no se verifica por código (eso añadiría un mensaje no pedido), y avisar de "ya tienes una reserva" es un oráculo limitado por el límite de peticiones. Cambiarlo cuesta una línea y una prueba.

### Protecciones sin captcha

`protection.ts` protege un endpoint público sin pedir captcha ni código por SMS.

- **Contadores atómicos en Redis** (`SET NX PX`, `INCR`, `PTTL`): 30 escrituras por hora y 600 lecturas por minuto por IP y página, y 20 respuestas 404 por minuto.
- **IPv6 por /64.** Quien recibe un IPv6 recibe el prefijo completo y cambiaría el final en cada petición para esquivar el límite. IPv4, e IPv4 escrito como IPv6, valen por la dirección completa. Contrapartida conocida: varias personas tras el mismo NAT IPv4 comparten el límite.
- **Qué pasa si Redis falla.** El límite por IP desaparece, pero la página sigue funcionando: el tope de la página, el límite por teléfono (3 por día) y la unicidad viven en la base de datos. El **tope de mensajes automáticos falla cerrado**: la reserva se hace y el mensaje no sale.
- **Token de apertura.** `<instante en base 36>.<HMAC de 32 hex>` sobre la dirección y el instante, comparado con `timingSafeEqual`. Caduca a las 6 horas y exige un tiempo mínimo de relleno, lo que junto a un campo señuelo detiene gran parte de los bots sin fricción para las personas.
- **Recuentos en la base de datos que incluyen las reservas canceladas** (límite por teléfono y tope de la página), para que nadie reserve y cancele en bucle. Los dos se recuentan otra vez dentro de la transacción, ya con el bloqueo tomado.

### Portal accesible

El calendario del portal es una cuadrícula con `role="grid"`: una sola parada con Tab, flechas para moverse, Inicio y Fin para el principio y el final de la semana, RePág y AvPág para cambiar de mes, Enter y Espacio para elegir. Un día sin horarios sigue recibiendo foco para los lectores de pantalla, pero no se puede elegir. "Hoy" es la hora del servidor vista en la zona de la página, no el reloj del navegador, y las etiquetas existen en tres idiomas.

## 2. Copiloto de correo con IA (módulo 6E)

Un generador que, a partir de una descripción, devuelve el asunto y un **proyecto de bloques** en JSON; el servidor lo convierte en correo. La IA nunca escribe HTML.

### Prompts propios de cada herramienta, en tres idiomas

Regla permanente del proyecto: toda función de IA tiene su propio prompt de sistema, embebido, específico de la herramienta y escrito en pt-BR, es y en. Son tres textos independientes, no uno con el idioma sustituido: cada idioma tiene su propio prompt, con las mismas reglas de seguridad y el mismo ejemplo.

- Nada de lo que escribe la persona entra en el prompt de sistema. El briefing, la instrucción de ajuste, la marca y el proyecto actual viajan en el mensaje del usuario, entre marcadores de datos, como contenido y nunca como órdenes.
- El único hueco variable del prompt es el idioma de salida. Las instrucciones de la empresa se añaden solo al final, con una etiqueta fija que aclara que no cambian las reglas anteriores.
- Los textos terminan con un ejemplo mínimo que el validador de la salida acepta; una prueba lo comprueba en los tres idiomas.

### La defensa real está en el servidor

El texto del prompt reduce la inyección de prompts, pero no la elimina. Las garantías vienen de comprobaciones que el modelo no puede saltarse:

- **Direcciones.** Solo valen las que escribió la persona, las de la marca y las del proyecto actual (`emailTemplateRequest.ts`). Una dirección inventada queda en blanco y la persona la completa.
- **Imágenes.** Solo números de la galería de la propia empresa, en formato que todos los clientes de correo abren (PNG, JPG, GIF), con un máximo de 12 y una suma de 5 MB comprobada **antes** de llamar a la IA.
- **Colores** de la paleta de la marca; si el contraste no alcanza, el servidor lo corrige.
- **Variables.** Solo `{{firstName}}`.
- **Validador estricto** de la salida; el HTML lo produce siempre el renderizador del servidor.
- **Revisión humana.** El endpoint devuelve un borrador; nada se envía ni se guarda sin que la persona lo aplique.

### Saneador de HTML por lista de permitidos

`htmlSanitizer.ts` limpia el HTML suelto de las plantillas antes de guardar, importar, previsualizar y enviar.

- **Lista de permitidos sobre `htmlparser2`**, nunca expresiones regulares sobre el documento. Las etiquetas peligrosas (`script`, `iframe`, `form`, `svg`, entre otras) salen con todo su contenido; los atributos `on*` y los `href` con `javascript:` desaparecen.
- **CSS vigilado.** Solo propiedades permitidas; se rechaza `url(`, `expression`, `@import`, la barra invertida y los comentarios, estos últimos sin regex porque buscarlos con una expresión regular sería cuadrático.
- **Idempotente.** Repite la pasada hasta que la salida deja de cambiar (máximo 4), porque quitar una etiqueta puede hacer que el lector reagrupe lo que queda. Y lo que genera el propio renderizador pasa sin cambios (hay pruebas "golden").
- **Tope de anidamiento de 500 etiquetas**, porque la pila de `htmlparser2` se vuelve cuadrática con millones de `<div>` repetidos.
- **`discarded` en vez de `changed`.** Solo avisa a la persona cuando de verdad se quitó algo (etiqueta, atributo, declaración, `<style>`, comentario); normalizar mayúsculas o cierres no genera aviso.
- **Segunda pasada tras sustituir variables.** Un contacto con el valor `javascript:` en un campo usado en un `href` no debe llegar al destinatario, así que el cuerpo se sanea de nuevo después de sustituir las variables.

## 3. Abstracción de canales (módulos 3, 4A y 4C)

Más de quince tipos de canal (WhatsApp por varias vías, Telegram, correo, WebChat, Instagram, Messenger) detrás de un mismo contrato.

- **`ChannelProvider` y eventos normalizados.** Cada proveedor implementa `start`, `stop`, `logout` y `requestPairingCode` y emite un conjunto cerrado de eventos (`message.inbound`, `message.ack`, `connection.update`, entre otros). El resto del sistema no sabe qué proveedor hay debajo.
- **Capacidades en una tabla fija** (`capabilities.ts`). La API no registra proveedores y el worker sí; una tabla estática hace que respondan igual, y el panel esconde las acciones que el canal no admite. Una prueba asegura que los proveedores leen esa misma tabla.
- **Familias de canal** (`isOfficialWhatsapp`, `isMetaSocial`, `hasMetaWindow`) en lugar de comparaciones de cadenas dispersas: las reglas de la ventana de 24 horas, los mensajes interactivos y los templates se enganchan a la familia.
- **Tipos registrados pero sin adaptador.** Un tipo sin documentación pública del proveedor se registra y se rechaza con 422, en vez de simular un soporte que no existe.

## 4. Webhooks de Meta y costos (módulos 4A y costos)

- **Verificación de firma.** `X-Hub-Signature-256` es el HMAC-SHA256 del cuerpo **bruto**. Se rechaza cualquier formato extraño (prefijo, longitud, hex inválido) antes de comparar y se compara con `timingSafeEqual` sobre buffers de igual tamaño.
- **Rotación del secreto de la app.** Tres firmas inválidas en 10 minutos para el mismo canal crean una única notificación para la empresa (contador con `INCR` y `EXPIRE`, y `SET NX` para el aviso). Sirve para detectar que el secreto se cambió en el panel de Meta.
- **Costos estimados, no oficiales.** La API oficial no dice de quién fue cada mensaje, así que el desglose por atendente, campaña y atención se calcula con los avisos de estado entregados de tipo `regular` multiplicados por un precio derivado de los días oficiales. La pantalla dice "estimado".
- **Reglas de dinero.** Las monedas nunca se suman; el detalle es de una sola moneda. Un máximo de 50 filas ordenadas por gasto. Los nombres de atendente, campaña y contacto se buscan siempre dentro de la empresa pedida, de modo que el mismo identificador en otra empresa nunca presta un nombre. El detalle se conserva un número limitado de días y la respuesta indica si el mes pedido todavía está dentro de esa retención.

## 5. Cómo se trabaja

Cada módulo pasa por una especificación, un plan con tareas en TDD (primero la prueba), la ejecución en una rama propia, una batería de verificación secuencial y un documento de aceptación con las decisiones y los riesgos conocidos. Los riesgos no resueltos se escriben, con su coste de arreglo, en lugar de esconderse.
