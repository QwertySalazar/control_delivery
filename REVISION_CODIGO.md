# 🔎 Revisión Técnica del Código — Control Delivery

> Fecha de revisión: 2026-12-10 · Commit revisado: `2d19b0e` (rama `main`)
> Alcance: `app.js`, `index.html`, `traccar_bridge.js`, `android-apk/**`, `.github/workflows/build-apk.yml`, ficheros de datos y documentación.

Este documento tiene dos partes:

1. **Cómo funciona el sistema** (para entender el código sin leer 13.000 líneas).
2. **Errores, deficiencias y carencias encontradas**, ordenadas por gravedad, con archivo y línea, cómo reproducirlas y cómo corregirlas.

---

## PARTE 1 — Cómo funciona el sistema

### 1.1 Las tres piezas

```text
┌────────────────────┐   HTTPS GET cada 10s    ┌───────────────────────┐   MQTT público     ┌──────────────────────┐
│ APK Android        │ ──────────────────────▶ │ traccar_bridge.js     │ ─────────────────▶ │ Mapa web             │
│ (repartidor)       │   /?id=..&lat=..&lon=.. │ (Node, Render free)   │  broker.emqx.io    │ index.html + app.js  │
└────────────────────┘                         │ estado EN MEMORIA     │                    │ estado en            │
┌────────────────────┐   MQTT + HTTP           │                       │ ◀── GET /api/drivers│ localStorage de cada │
│ Portal web         │ ──────────────────────▶ │                       │     cada 10s        │ navegador            │
│ repartidor (mismo  │                         └───────────────────────┘                    └──────────────────────┘
│ app.js, ?repartidor=)                                                                          ▲
└────────────────────┘ ───────────── MQTT directo (GPS_UPDATE, STATUS_UPDATE…) ───────────────────┘
```

| Pieza | Archivos | Qué hace |
|---|---|---|
| **Mapa de despacho** | `index.html`, `app.js` (4.208 líneas), `style.css`, `leaflet.js`, `mqtt.min.js` | Pinta los 91 CP activos coloreados por cocina, calcula cocina asignada/más cercana, detecta fronteras entre CP, busca direcciones (Nominatim), muestra repartidores en vivo y permite asignar "pedidos". |
| **Portal web del repartidor** | El mismo `app.js` (sección "PORTAL DEL REPARTIDOR", líneas ~2403–3070) | Pantalla móvil dentro de la misma web. Usa `navigator.geolocation` y emite GPS por MQTT + HTTP. Solo funciona con la pantalla encendida. |
| **Puente HTTP → MQTT** | `traccar_bridge.js`, `package.json` | Servidor Node sin framework. Recibe pings (APK, Traccar Client, portal web), guarda la última posición de cada repartidor **en memoria** y la reenvía al topic MQTT `madrid_fleet_sync_channel_v1/events`. Expone `/api/drivers`, `/pause`, `/reset`, `/health`. |
| **APK nativa** | `android-apk/` (Kotlin) | Foreground service que lee GPS cada 5s (FusedLocation) y envía al puente cada 10s. Identificación por nombre → slug (`Andrés Vega` → `andres_vega`). |
| **CI** | `.github/workflows/build-apk.yml` | Compila un APK **debug** en cada push a `android-apk/**`. |
| **Datos** | `madrid_cp_data.js` (GeoJSON 297 CP, 3 MB), `madrid_streets_data.js` (calles por CP), `madrid_capital_data.js`, `madrid_cp_enriched.json` | Polígonos y metadatos de CP. |
| **Páginas auxiliares** | `plano_cartesiano_cocinas.html` (7.104 líneas, SVG estático), `guia_repartidores.html/.pdf` | Láminas imprimibles y guía para repartidores. |

### 1.2 Modelo de zonas (app.js:131–214)

- 3 cocinas fijas (`COCINAS`): Norte (28027), Fuencarral (28034), Alcorcón (28924).
- `KITCHEN_ASSIGNED_ZONES` define qué CP atiende cada cocina: **Norte 40, Fuencarral 16, Alcorcón 35 = 91 CP activos** (28023 desactivado).
- `getStyle()` colorea: azul = Norte, ámbar = Fuencarral, verde = Alcorcón.
- "Cocina óptima" de un CP = la **asignada** si existe; si no, la más cercana en línea recta (`calculateKitchenRankings`, app.js:781).

### 1.3 Funcionalidades del mapa

- **Hover/clic en CP** → HUD con CP, zona, cocina asignada, distancia, repartidor más cercano.
- **Vecinos/fronteras** (`computeCpNeighbors`, app.js:390): dos CP son vecinos si algún vértice muestreado está a < ~240 m. `checkBoundaryProximity` avisa si una dirección está a < 250 m del límite.
- **Búsqueda**: dígitos → CP; texto → calles locales + Nominatim (debounce 350 ms).
- **Flota**: `drivers[]` en memoria + `localStorage['madrid_delivery_drivers_traccar_v3']`. Se alimenta de 4 fuentes: MQTT, `GET /api/drivers` cada 10s, `BroadcastChannel` y evento `storage` (otras pestañas).
- **Repartidor óptimo** (`calculateDriverDistances`, app.js:1833): distancia × penalización por estado (`en_cocina` ×1.2, `en_reparto` ×2.5, `inactivo` ×10).
- **Asignar pedido**: cambia el estado del repartidor a `en_reparto` con `currentOrder = {cp, address: nombreZona}` y emite `ORDER_ASSIGNED` por MQTT.

### 1.4 Eventos MQTT (todos en el mismo topic)

| Tipo | Quién lo emite | Efecto en el mapa |
|---|---|---|
| `GPS_UPDATE` | Puente, portal web, arrastrar marcador | Crea/actualiza repartidor, mueve marcador, estela de 50 puntos |
| `GPS_PAUSED` | Puente (`/pause`), portal web | `isGpsActive = false` |
| `STATUS_UPDATE` | Mapa, portal web | Cambia estado |
| `ORDER_ASSIGNED` / `ORDER_DELIVERED` | Mapa / portal web | Pedido en curso |
| `DRIVER_REGISTERED` | Portal web / formulario del mapa | Alta de repartidor |
| `FLEET_RESET` | Puente (`/reset`), botón "Limpiar" del mapa | Borra toda la flota |

### 1.5 APK — ciclo de vida

1. `MainActivity` guarda perfil (`PrefsStore.saveDriverProfile`) → pide permisos (fina, notificaciones, segundo plano) → comprueba GPS → pide ignorar optimización de batería → `startForegroundService(ACTION_START)`.
2. `LocationForegroundService.startTrackingLoop()`: wake lock parcial sin timeout, `requestLocationUpdates` cada 5s, y un `ScheduledExecutor` cada 10s que envía la última posición si tiene < 9s, o pide `getCurrentLocation`.
3. `sendLocationHttp()` hace `GET https://traccar-bridge.onrender.com/?id=..&name=..&lat=..` y guarda el resultado en `SharedPreferences` para la UI.
4. "Finalizar turno" → `GET /pause?id=..` y para el servicio.

---

## PARTE 2 — Errores, deficiencias y carencias

Leyenda de gravedad:
- 🔴 **Crítico**: seguridad/privacidad o pérdida de datos/funcionalidad central.
- 🟠 **Alto**: bug funcional confirmado que el usuario va a notar.
- 🟡 **Medio**: comportamiento incorrecto en casos concretos o deuda que causará bugs.
- ⚪ **Bajo**: calidad, rendimiento menor, documentación.

### Resumen

| # | Gravedad | Problema | Dónde |
|---|---|---|---|
| 1 | 🔴 | Ubicaciones de los repartidores publicadas en un broker MQTT **público** sin autenticación | `app.js:2067`, `traccar_bridge.js:15` |
| 2 | 🔴 | Cualquiera puede enviar posiciones falsas o **borrar toda la flota** (`/reset` y `FLEET_RESET` sin autenticación) | `traccar_bridge.js:246`, `app.js:2219` |
| 3 | 🔴 | **XSS**: el nombre del repartidor se inserta como HTML sin escapar (mapa y panel del puente) | `app.js:1701,1766,2008,2510`, `traccar_bridge.js:368-372` |
| 4 | 🔴 | Login del portal web inexistente en la práctica (PIN `1234` en el cliente y PIN vacío aceptado) | `app.js:4130` |
| 5 | 🟠 | El botón **"Limpiar ubicaciones"** del mapa se deshace solo en 10 segundos | `app.js:3902-3913` + `2076` |
| 6 | 🟠 | Repartidor que **finaliza turno en el portal web vuelve a aparecer como "Libre"** a los 10s | `app.js:2089-2091`, `2290-2310` |
| 7 | 🟠 | Repartidores **en pausa, sin señal o con posición inventada** se proponen como "repartidor óptimo" | `app.js:1833-1855`, `2345-2351`, `3944`, `4095` |
| 8 | 🟠 | Batería al **1 % se muestra como 100 %** | `traccar_bridge.js:53` |
| 9 | 🟠 | La APK puede enviar una **posición antigua como si fuera actual** | `LocationForegroundService.kt:265,276,285` |
| 10 | 🟠 | Cada APK compilada en CI tiene **firma distinta** → no se puede actualizar encima, hay que desinstalar | `.github/workflows/build-apk.yml` |
| 11 | 🟠 | Tras **reiniciar el móvil** (o si el sistema mata la app) la APK dice "En turno" pero no envía nada | `PrefsStore.kt`, `AndroidManifest.xml` |
| 12 | 🟠 | Los **pedidos no llegan a la APK** y no se guardan en ningún servidor | `app.js:1910-1942`, APK |
| 13 | 🟠 | Dirección fuera de zona se etiqueta como **CP 28001** | `app.js:3574-3576` |
| 14 | 🟡 | `setScope('comunidad')`: alcance inexistente | `app.js:1138`, `1474` |
| 15 | 🟡 | Estado del puente solo en memoria: se pierde en cada reinicio/suspensión de Render | `traccar_bridge.js:39` |
| 16 | 🟡 | Repartidores nunca caducan (ni en el puente ni en el mapa) | `traccar_bridge.js`, `app.js` |
| 17 | 🟡 | Identidad del repartidor = su nombre: colisiones y suplantación | `PrefsStore.kt:460`, `app.js:3004-3008`, `MainActivity.kt:245` |
| 18 | 🟡 | La APK no guarda pings sin red (se pierden) | `LocationForegroundService.kt:121` |
| 19 | 🟡 | Calles **inventadas** para 24 CP activos sin datos | `app.js:3083-3088` |
| 20 | 🟡 | Contadores de CP escritos a mano y desactualizados (38/89/55/298) | `app.js:593-601, 1010, 1125`, `README.md` |
| 21 | 🟡 | Eventos duplicados (MQTT + HTTP, BroadcastChannel + storage) | `app.js:2101-2117`, `2880-2909` |
| 22 | 🟡 | Riesgo de crash en Android 14 al reiniciar el servicio sin permiso de segundo plano | `LocationForegroundService.kt:188-196, 210-222` |
| 23 | ⚪ | Ficheros pesados sin uso (3,2 MB + 200 KB cargados para nada) | `madrid_cp_enriched.json`, `madrid_capital_data.js` |
| 24 | ⚪ | Varios menores (ver §2.4) | — |

---

### 2.1 🔴 Críticos (seguridad y privacidad)

#### 1. Ubicaciones en un broker MQTT público
- **Dónde**: `app.js:2067-2068` (`wss://broker.emqx.io:8084/mqtt`), `traccar_bridge.js:15-16`.
- **Qué pasa**: `broker.emqx.io` es un broker **de pruebas público**. Cualquier persona que conozca (o adivine) el topic `madrid_fleet_sync_channel_v1/events` puede suscribirse con cualquier cliente MQTT y ver **en tiempo real la posición, nombre, batería y teléfono** de todos los repartidores (el portal web envía el objeto `driver` completo, incluido `phone`, app.js:2883). El topic está además en el código público de GitHub.
- **Impacto**: datos de localización de trabajadores = datos personales (RGPD). Riesgo legal y de seguridad física.
- **Cómo corregir**:
  - Usar un broker privado con usuario/contraseña y ACL (EMQX Cloud Serverless, HiveMQ Cloud y similares tienen plan gratuito), **o** eliminar MQTT del navegador y que el mapa reciba datos solo del puente (SSE/WebSocket propio en el mismo servidor de Render), con autenticación.
  - No enviar nunca el objeto `driver` completo; solo los campos necesarios.

#### 2. Escritura anónima: posiciones falsas y borrado de la flota
- **Dónde**: `traccar_bridge.js:179-418` (ningún endpoint pide credenciales), `traccar_bridge.js:246` (`/reset`, y también **cualquier URL con `?reset=1` o `?limpiar=1`**), `app.js:2219` (cualquier `FLEET_RESET` por MQTT borra la flota de todos los mapas).
- **Reproducir**: abrir en un navegador `https://traccar-bridge.onrender.com/?reset=1` → se borran todos los repartidores de todos los mapas abiertos. Con `/?id=juan&lat=40.4&lon=-3.7` cualquiera crea o mueve un repartidor.
- **Riesgo extra**: `/reset` es un `GET`; previsualizadores de enlaces (WhatsApp, Slack) o crawlers pueden dispararlo solo con pegar el enlace.
- **Cómo corregir**:
  - Token secreto por dispositivo (o uno compartido para empezar) en cabecera `Authorization`, validado en el puente. Variable de entorno en Render.
  - `/reset` solo por `POST` con token de administrador. Eliminar los alias `?reset=1` / `?limpiar=1`.
  - En el mapa, aceptar `FLEET_RESET` solo si viene del canal autenticado.

#### 3. XSS (inyección de HTML/JS) por el nombre del repartidor
- **Dónde**:
  - Mapa: `app.js:1701, 1704, 1719, 1766, 1770, 2008, 2016, 2510, 3321` insertan `driver.name` / `driver.vehicle` dentro de `innerHTML` o plantillas HTML sin escapar.
  - Puente: `traccar_bridge.js:368-372` hace lo mismo en el panel `/`.
- **Reproducir**: `GET /?id=x&name=<img src=x onerror=alert(document.cookie)>&lat=40.4&lon=-3.7` → el script se ejecuta en el navegador de **cada despachador** que tenga el mapa abierto y en el panel del puente (con el botón de reset al lado).
- **Cómo corregir**: crear una función `escapeHtml()` y usarla en **toda** interpolación de datos externos (nombres, vehículos, direcciones de Nominatim, `query` del buscador), o construir los nodos con `textContent`. En el puente, escapar igual. Validar también en el puente: nombre ≤ 60 caracteres, vehículo de una lista blanca.

#### 4. Login del portal web ficticio
- **Dónde**: `app.js:4130` → `if (pin && pin !== '1234')`.
- **Qué pasa**: el PIN está en el código del cliente, es el mismo para todos, y **si se deja vacío entra igual**. Además `?repartidor=a` entra como el primer repartidor cuyo nombre contenga "a" (`app.js:3007`, `includes`).
- **Cómo corregir**: si el portal web se mantiene, la autenticación debe validarse en el servidor (token por repartidor). Si la APK sustituye al portal, valorar eliminar el portal web.

---

### 2.2 🟠 Altos (bugs funcionales confirmados)

#### 5. "Limpiar ubicaciones" en el mapa no funciona
- **Dónde**: `app.js:3902-3913`.
- **Qué pasa**: el botón borra el `localStorage` y emite `FLEET_RESET` por MQTT, pero **no llama a `/reset` del puente**. A los ≤ 10 s, `syncWithTraccarBridge()` (app.js:2076) descarga `/api/drivers`, que sigue teniendo a todos, y los vuelve a crear.
- **Corregir**: que el botón llame a `POST /reset` del puente (con token de administrador, ver #2) y solo después limpie localmente.

#### 6. Un repartidor que finaliza turno en el portal web "resucita" como Libre
- **Dónde**: `toggleDriverShift`/`stopGpsSharing` (app.js:2573, 2746) avisan solo por MQTT; **no llaman a `/pause` del puente**. Luego, en `syncWithTraccarBridge` (app.js:2089) el puente sigue diciendo `isGpsActive: true` → `activeStateChanged = true` → se salta el filtro de antigüedad (app.js:2291) → `handleIncomingFleetEvent` pone `isGpsActive = true` y cambia `inactivo` → `disponible` (app.js:2308-2310). Se repite cada 10 s.
- **Corregir**: el portal web debe llamar a `GET /pause?id=` (como la APK). Y en la sincronización HTTP no dar prioridad a un cambio de estado si su `timestamp` es **más antiguo** que el último evento local.

#### 7. Se propone como "repartidor óptimo" a quien no está disponible
- **Dónde**: `calculateDriverDistances` (app.js:1833-1855).
- **Qué pasa**:
  - `GPS_PAUSED` (fin de turno en la APK) solo pone `isGpsActive = false`; el `status` sigue en `disponible` (app.js:2345-2351) → penalización ×1.0.
  - No se tiene en cuenta la antigüedad de la señal: alguien sin señal desde hace 3 horas compite con su última posición.
  - Los repartidores creados con el formulario del mapa (app.js:3944-3954) o el registro web (app.js:4095-4096) reciben una **posición aleatoria cerca de la cocina** y entran en el ranking como si fuera real.
- **Corregir**: excluir del ranking (o mandar al final) a quien tenga `isGpsActive === false`, `status === 'inactivo'`, sin `lastGpsTime` o con señal > 60 s. Al recibir `GPS_PAUSED`, poner también `status = 'inactivo'`.

#### 8. Batería al 1 % aparece como 100 %
- **Dónde**: `traccar_bridge.js:53` → `(num > 0 && num <= 1) ? Math.round(num * 100) : …`
- **Qué pasa**: la APK envía porcentaje entero (`batt=1`). La heurística "si es ≤ 1 es una fracción" lo convierte en 100 %. Justo cuando el repartidor está a punto de quedarse sin batería, la central ve 100 %.
- **Corregir**: tratar como fracción solo si **no es entero** (`num < 1 || !Number.isInteger(num)`), o usar un parámetro explícito por fuente (`apk_custom` siempre porcentaje).

#### 9. La APK puede enviar una posición vieja como actual
- **Dónde**: `LocationForegroundService.kt:265, 276, 285` (y `MainActivity.kt:446, 465`).
- **Qué pasa**: si `getCurrentLocation` no devuelve nada, se usa `lastLocation` o `getLastKnownLocation()` **sin comprobar su antigüedad** (puede tener horas). Además no se envía la hora del fix (`loc.time`): el puente pone `timestamp = Date.now()` (traccar_bridge.js:334), así que el mapa la muestra "🟢 En vivo (hace 2s)".
- **Corregir**: enviar `fixTime=loc.time` y que el puente lo use como `timestamp`; descartar o marcar como "posición aproximada" las ubicaciones con > 30–60 s de antigüedad.

#### 10. El APK de GitHub Actions no se puede actualizar sobre el anterior
- **Dónde**: `.github/workflows/build-apk.yml` (paso `gradle assembleDebug`).
- **Qué pasa**: el APK debug se firma con `~/.android/debug.keystore`, que **se genera nuevo en cada runner**. Cada build tiene una firma distinta → Android rechaza la actualización ("App no instalada / conflicto de paquete"). El repartidor tiene que desinstalar (y pierde su perfil). Además `versionCode = 1` fijo (`app/build.gradle.kts:613`).
- **Corregir**: crear un keystore propio, guardarlo como *secret* de GitHub (base64) y configurar `signingConfigs` (idealmente compilar `assembleRelease`). Incrementar `versionCode` automáticamente (p. ej. con `github.run_number`).

#### 11. Tras reinicio del móvil la APK miente: "En turno" sin enviar
- **Dónde**: `PrefsStore.isShiftActive` (guardado en SharedPreferences) + no existe `BroadcastReceiver` de `BOOT_COMPLETED` en `AndroidManifest.xml`.
- **Qué pasa**: si el móvil se reinicia, se queda sin batería, o un fabricante agresivo (Xiaomi, Huawei…) mata el servicio y no lo reinicia, `shift_active` sigue en `true`. Al abrir la app, la UI muestra "🟢 En Turno (10s)" y el botón "Finalizar", pero **no hay servicio corriendo**. `allowBackup="true"` puede incluso restaurar ese estado en un móvil nuevo.
- **Corregir**: en `MainActivity.onStart` comprobar si el servicio está vivo de verdad (p. ej. un flag estático `isRunning` en el servicio o un *heartbeat* con timestamp del último envío) y, si no, ofrecer "Reanudar turno" o relanzarlo. Opcional: `BOOT_COMPLETED` para relanzar. Poner `allowBackup="false"` o excluir esas preferencias.

#### 12. Los pedidos no llegan a la APK ni se guardan
- **Dónde**: `assignDriverToOrder` (app.js:1910-1942).
- **Qué pasa**:
  - El pedido solo existe en el `localStorage` del navegador que lo asignó y en un mensaje MQTT puntual. Si otro despachador abre el mapa después, **no ve los pedidos ni los estados**; el puente no guarda ni `status` ni `currentOrder`.
  - El único receptor de `ORDER_ASSIGNED` es el portal web. **La APK no escucha nada**: el repartidor con APK nunca se entera de que tiene un pedido.
  - El "pedido" es solo un CP + nombre de zona (sin dirección, cliente ni ID). No hay historial.
- **Corregir**: decidir si la asignación de pedidos es parte del producto. Si lo es, hace falta un backend con persistencia (aunque sea SQLite/Postgres gratuito o Firebase/Supabase) y un canal hacia la APK (respuesta del propio ping de 10s con el pedido pendiente, o push FCM).

#### 13. Dirección fuera de zona = "CP 28001"
- **Dónde**: `handleAddressFound` (app.js:3574-3576).
- **Qué pasa**: si la dirección no cae en ningún CP activo (p. ej. Getafe, Las Rozas, o 28023 que está desactivado), se selecciona **28001** y se muestra "📍 Dirección ubicada en CP 28001 (Recoletos)" con su cocina asignada. El despachador puede asignar un pedido a una zona que no se atiende.
- **Corregir**: mostrar "⚠️ Fuera de zona de reparto", poner el marcador y calcular solo la cocina más cercana, sin seleccionar ningún CP.

---

### 2.3 🟡 Medios

#### 14. `setScope('comunidad')` usa un alcance que no existe
- **Dónde**: `app.js:1138` y `app.js:1474`. Los alcances válidos son `area | norte | fuencarral | alcorcon | capital`.
- **Efecto**: funciona "por casualidad" (cae en el `else` → todos los CP), pero **todos los botones de alcance quedan desmarcados** y el contador inferior dice "89 CP". Ocurre al pulsar un chip de CP de otra cocina o la cocina de Alcorcón estando en "Capital".
- **Corregir**: cambiar por `setScope('area')`.

#### 15. El puente guarda todo en memoria
- **Dónde**: `traccar_bridge.js:39` (`const lastDriverUpdates = {}`).
- **Efecto**: Render gratuito se suspende tras 15 min sin tráfico y reinicia en cada deploy → `/api/drivers` vuelve vacío. Los mapas conservan su `localStorage`, pero un mapa nuevo o la APK ("Ver activos") no ven a nadie.
- **Mitigación ya prevista**: un monitor de **UptimeRobot** cada 5 min sobre `/health` evita la suspensión por inactividad (paso a paso en `README.md` y en `guia_cliente.pdf`). **No evita** la pérdida de datos en cada deploy o reinicio de Render.
- **Corregir**: persistir en una BD (Redis/Upstash, Supabase, etc.) o al menos aceptar esta limitación de forma explícita.

#### 16. Los repartidores no caducan nunca
- **Dónde**: ni el puente ni el mapa eliminan entradas antiguas.
- **Efecto**: el repartidor de ayer sigue en la lista, en el ranking y en el diálogo "Ver activos" de la APK, hasta que alguien pulsa reset (que borra a todos).
- **Corregir**: en el puente, purgar entradas con > X horas sin señal (`setInterval`). En el mapa, ocultar o atenuar a quien lleve > N minutos sin señal.

#### 17. La identidad del repartidor es su nombre
- **Dónde**: `PrefsStore.normalizeDriverId` (`Andrés Vega` → `andres_vega`), `findMatchingDriver` (app.js:1582, compara id **y** nombre en cruzado), `checkUrlForDriver` (app.js:3004-3008, coincidencia parcial con `includes`), `btnCopyDriverLink` (app.js:4143, usa solo el **primer nombre**).
- **Efecto**: dos "Juan" se fusionan en un solo marcador que salta entre dos posiciones. El diálogo "📋 Ver activos" de la APK permite elegir **el perfil de otra persona** y emitir en su nombre. El enlace copiado `?repartidor=juan` puede abrir el perfil de otro Juan.
- **Corregir**: ID único por dispositivo (UUID generado en la APK al instalar, o asignado por el administrador) + nombre solo para mostrar. Quitar "Ver activos" o limitarlo a perfiles sin emisión reciente.

#### 18. La APK no guarda pings sin conexión
- **Dónde**: `LocationForegroundService.kt:121-132` (si falla la red, se descarta).
- **Efecto**: en túneles, garajes o zonas sin cobertura se pierde el recorrido.
- **Corregir**: cola local (Room o un fichero) con reintento y envío por lotes al recuperar red. Ojo: el puente ya acepta un array JSON en `POST` (`extractNormalizedLocations`).

#### 19. Calles inventadas
- **Dónde**: `app.js:3083-3088`.
- **Qué pasa**: 24 de los 91 CP activos (28109, 28702, 28703, 28670 y casi todo Alcorcón/Móstoles: 2890x–2894x) no tienen entrada en `madrid_streets_data.js`. Se muestran calles genéricas como "Calle de la Iglesia" o "Plaza Mayor / Centro urbano" **como si fueran reales**, y al pulsarlas se geocodifican (pueden llevar a otro municipio).
- **Corregir**: completar los datos o mostrar "Sin callejero para este CP".

#### 20. Contadores escritos a mano y desactualizados
- `app.js:593` y `1010` dicen **38** CP para Norte (son **40**); `app.js:601` dice **89** activos (son **91**); `app.js:1125` dice "55 CPs Capital / 298 CPs Comunidad"; `README.md` dice 55 y 298. `index.html` ya dice 40 y 91.
- **Corregir**: calcularlos con `KITCHEN_ASSIGNED_ZONES.norte.length`, `ACTIVE_DELIVERY_CPS.size`, etc. Lo mismo aplica a `plano_cartesiano_cocinas.html`, que es **SVG estático sin script**: cualquier cambio de asignación de CP hay que repetirlo a mano ahí (riesgo de que no coincidan).

#### 21. Eventos duplicados
- El portal web envía cada posición **por MQTT y por HTTP** (app.js:2880-2909); el puente la reenvía por MQTT → el mapa recibe 2 eventos.
- Entre pestañas del mismo navegador llega el mismo evento por `BroadcastChannel` **y** por el evento `storage` (app.js:2101-2117) → se procesa dos veces (toasts dobles).
- **Corregir**: un solo camino de envío (HTTP al puente) y una sola vía entre pestañas.

#### 22. Riesgo de crash del servicio en Android 14
- Si el usuario pulsa "Continuar" sin conceder "Permitir todo el tiempo" (`MainActivity.kt:374`), el servicio funciona mientras se inició desde la app. Pero si el sistema lo mata y lo relanza por `START_STICKY` (intent `null` → `ACTION_START`), `startForeground(..., FOREGROUND_SERVICE_TYPE_LOCATION)` desde segundo plano sin permiso de segundo plano puede lanzar `SecurityException`, y no está protegido con `try/catch` (`LocationForegroundService.kt:210-222`).
- **Corregir**: envolver `startForeground` en `try/catch`. Si falla: `setShiftActive(false)`, avisar con una notificación y `stopSelf()`.

---

### 2.4 ⚪ Bajos / calidad

| Problema | Dónde | Comentario |
|---|---|---|
| `madrid_cp_enriched.json` (3,2 MB) no se usa en ningún sitio | raíz | Duplicado de `madrid_cp_data.js`. Borrar. |
| `madrid_capital_data.js` (200 KB) se descarga pero `MADRID_CAPITAL_GEOJSON` nunca se usa | `index.html:764` | Quitar el `<script>`. |
| `closeStreetsDrawer` definida dos veces y `closeStreetsBtn` con dos listeners | `app.js:3114`, `3829`, `3216`, `3834` | Limpieza. |
| `showToast` no cancela el temporizador anterior → toasts que desaparecen antes de tiempo | `app.js:4196` | Guardar y limpiar el `setTimeout`. |
| Búsqueda Nominatim sin `AbortController`: una respuesta lenta puede sobrescribir resultados más nuevos | `app.js:3451` | Cancelar la petición anterior. |
| Punto-en-polígono ignora huecos (solo anillo exterior); distancia a frontera no mide el segmento de cierre | `app.js:1180-1214`, `1256` | Impacto pequeño. |
| Marcadores de repartidor **arrastrables**: el despachador puede mover sin querer a un repartidor real y difundir una posición falsa | `app.js:1718-1751` | Desactivar `draggable` para repartidores con GPS. |
| El puente no limita el tamaño del body ni el ritmo de peticiones | `traccar_bridge.js:292-295` | Riesgo de DoS por memoria. |
| `url.parse` está obsoleto | `traccar_bridge.js:191` | Usar `new URL(req.url, 'http://x')`. |
| El puente no publica nada si MQTT está reconectando (solo guarda) | `traccar_bridge.js:347-352` | Aceptable porque hay sincronización HTTP, pero conviene saberlo. |
| GPS de alta precisión cada 5 s + wake lock sin timeout | `LocationForegroundService.kt:229, 383` | Consumo alto de batería en turnos largos. Valorar `PRIORITY_BALANCED` estando parado. |
| `MainActivity` marca el turno activo **antes** de que el servicio confirme | `MainActivity.kt:410` | Si el servicio falla, la UI miente. |
| Peticiones `getCurrentLocation` pueden solaparse si el GPS tarda > 10 s | `LocationForegroundService.kt:251` | Posibles envíos dobles. |
| Toda la configuración (URL del puente, broker, topic) está repetida en APK, puente y web | varios | Centralizar o al menos documentar en un solo lugar. |
| Ni la APK ni el puente tienen tests; `app.js` es un único fichero de 4.200 líneas con todo dentro de `initApp()` | — | Dificulta el mantenimiento: separar en módulos (mapa, flota, sync, portal, búsqueda). |

### 2.5 Documentación desactualizada o contradictoria

- `README.md` habla de "55 códigos de Capital y 298 de la Comunidad"; el producto trabaja con **91 CP activos**.
- `TRACCAR_GUIA.md` recomienda **Glitch** (ya no ofrece hosting de proyectos) y una URL `http://TU_SERVIDOR:5055`; hoy el puente está en Render por HTTPS.
- `index.html:734` y el panel del puente (`traccar_bridge.js:400-403`) piden instalar **Traccar Client**, mientras el README dice que la herramienta oficial es la **APK propia**. Conviene decidir cuál se usa y unificar los textos y `guia_repartidores.html/.pdf`.

---

## PARTE 3 — Orden de corrección recomendado

1. **Seguridad mínima (antes de usarlo con repartidores reales)**: #1 broker privado o quitar MQTT del navegador, #2 token en el puente y `/reset` protegido, #3 escapar HTML.
2. **Bugs que confunden al despachador**: #5, #6, #7, #13, #14 (cambios pequeños en `app.js`).
3. **Fiabilidad de la APK**: #8 (una línea en el puente), #9, #10 (keystore en CI), #11, #22.
4. **Producto**: decidir si el sistema de pedidos va en serio (#12) → backend con persistencia (#15, #16) e identidad por dispositivo (#17).
5. **Limpieza**: contadores dinámicos (#20), ficheros sin uso (#23), documentación (§2.5), dividir `app.js` en módulos.

> Nota: esta revisión se hizo leyendo el código y comprobando los datos con Node (cobertura de polígonos y calles de los 91 CP). No se ejecutó la APK en un dispositivo ni se hicieron peticiones al puente de producción.
