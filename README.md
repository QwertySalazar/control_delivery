# 🗺️ Control Delivery — Mapa de Madrid y Gestión de Cocinas

Visualizador cartográfico interactivo de **Códigos Postales de la Comunidad y Capital de Madrid**, con cálculo automático de distancias a cocinas operativas, detección de fronteras limítrofes y base para seguimiento de repartidores en tiempo real.

---

## 🍳 Cocinas Operativas Fijas

* **🍳 Cocina Norte:** Av. de 25 de Septiembre, 8 (CP 28027, San Blas - Salvador)
* **🍳 Cocina Fuencarral:** C/ Sangenjo, 29 (CP 28034, Fuencarral - La Paz)
* **🍳 Cocina Alcorcón:** Plaza Príncipes de España, 2 (CP 28924, Parque Lisboa)

---

## 🌟 Funcionalidades Principales

1. **Cartografía de Códigos Postales:**
   - Visualización y resaltado dinámico de los 55 códigos postales de Madrid Capital y 298 de la Comunidad de Madrid.
   - Puntos interactivos con cambio dinámico de alcance (*Capital* vs *Comunidad*).

2. **Detección de Cocina Óptima:**
   - Cálculo geodésico de distancias en tiempo real desde el código postal o dirección seleccionada hacia cada una de las 3 cocinas.
   - Trazado de ruta directa animada en el mapa hacia la cocina más cercana.

3. **Detección de Fronteras y Zonas Limítrofes:**
   - Si una dirección o código postal se ubica a menos de 250 metros del límite de otro código postal, se alumbra tenuemente la zona vecina y se emite alerta en el panel HUD.

4. **Buscador Inteligente:**
   - Búsqueda por código postal, nombre de barrio o dirección exacta con geocodificación.
   - Acceso directo a las 3 cocinas y visualización previa de la cocina más cercana en los resultados.

5. **Panel de Calles y Direcciones a Demanda:**
   - La lista de direcciones permanece oculta por defecto para no saturar la vista, permitiendo al usuario decidir cuándo desplegarla.
   - Pestaña de ranking con las 3 opciones de cocinas ordenadas por cercanía.

---

## 🚀 Despliegue en GitHub Pages

Para ver la aplicación web online directamente en el navegador:
* URL pública: **`https://qwertysalazar.github.io/control_delivery/`**

---

## 💻 Ejecución Local

Para ejecutarlo localmente en cualquier ordenador:
1. Clonar el repositorio o descargar el ZIP.
2. Hacer doble clic en `abrir_mapa.bat` o abrir directamente `index.html` en el navegador.
3. 100% libre de dependencias externas bloqueantes: utiliza librerías locales y capas base gratuitas de alta disponibilidad (Esri Canvas, IGN España).

---

## 🔄 Arquitectura de Seguimiento GPS en Vivo (APK → Puente Render → Mapa General)

El sistema conecta la app móvil de los repartidores con el mapa central mediante tres piezas:

```text
[APK Android (cada 10s)] ──HTTPS GET──▶ [traccar_bridge.js en Render] ──MQTT (emqx.io)──▶ [Mapa Central (index.html / app.js)]
                                                   │                                                    ▲
                                                   └──────── Respaldo HTTP (/api/drivers cada 10s) ─────┘
```

1. **App Nativa Android (`android-apk/`):**
   - **Paquete:** `com.controldelivery.repartidor` (`minSdk = 26`, `targetSdk = 34`, `compileSdk = 34`).
   - **Identificación del repartidor** ([PrefsStore.kt](android-apk/app/src/main/java/com/controldelivery/repartidor/PrefsStore.kt), [MainActivity.kt](android-apk/app/src/main/java/com/controldelivery/repartidor/MainActivity.kt), [activity_main.xml](android-apk/app/src/main/res/layout/activity_main.xml)):
     - Antes de iniciar turno, el repartidor escribe su **nombre** (ej. `Andrés Vega`), elige su **vehículo** (`Moto 🛵`, `Bici 🚴`, `Coche 🚗`, `Patinete 🛴`) y su **cocina base** (`norte`, `fuencarral`, `alcorcon`), o pulsa **`📋 Ver activos`** para seleccionar un perfil existente desde `/api/drivers`.
     - El identificador se normaliza sin tildes ni espacios (`andres_vega`), mientras que el nombre legible (`Andrés Vega`) se conserva para mostrarlo en el mapa. Los campos quedan bloqueados mientras el turno esté activo.
   - **2 controles principales:**
     - **Iniciar / Finalizar Turno:** ejecuta `LocationForegroundService` (`foregroundServiceType="location"`, `PARTIAL_WAKE_LOCK`) con `LocationCallback` cada 5s y envío obligatorio estricto cada **10 segundos** (`INTERVAL_MS = 10_000L`), incluso con pantalla bloqueada o usando Google Maps / Waze. Al finalizar turno avisa a `/pause`.
     - **Actualizar Ubicación Ahora (`ACTION_FORCE_PING`):** fuerza una lectura GPS inmediata (con respaldo de `GPS_PROVIDER`, `NETWORK_PROVIDER` y `PASSIVE_PROVIDER`) para recuperarse si hubo error de red o pérdida temporal de señal.
   - **Validaciones en móvil:** comprueba que el GPS del dispositivo esté encendido (`ensureDeviceGpsEnabled`), solicita ubicación `"Permitir todo el tiempo"` y recomienda batería `"Sin restricciones"`.

2. **Puente HTTP ↔ MQTT (`traccar_bridge.js` + `package.json`):**
   - Desplegado en Render: **`https://traccar-bridge.onrender.com`**.
   - Retransmite pings de `apk_custom`, `traccar_client`, `traccar` y `web_portal` al broker MQTT `mqtt://broker.emqx.io:1883` en el canal `madrid_fleet_sync_channel_v1/events`.
   - **Endpoints principales:**
     - `GET /` — Panel HTML de estado (se auto-refresca cada 10s).
     - `GET /?id=...&name=...&vehicle=...&kitchenId=...&lat=...&lon=...&speed=...&speedUnit=kmh&accuracy=...&bearing=...&batt=...&forced=...&source=apk_custom` — Recepción de coordenadas (también soporta POST/JSON de Traccar Client).
     - `GET /api/drivers` — Lista JSON en vivo de repartidores activos (consultada cada 10s por `app.js` y bajo demanda por la APK).
     - `GET /pause?id=<driverId>` — Marca `isGpsActive = false`, actualiza `timestamp` y emite `GPS_PAUSED`.
     - `GET /reset` — Limpia repartidores en servidor y emite `FLEET_RESET` al mapa.
     - `GET /health` (o `/ping`) — Estado ligero del puente para monitores externos.

3. **Mapa General (`index.html` + `app.js`):**
   - Escucha en tiempo real vía WebSocket MQTT (`wss://broker.emqx.io:8084/mqtt`, topic `madrid_fleet_sync_channel_v1/events`) y sincroniza cada 10s contra `https://traccar-bridge.onrender.com/api/drivers`.
   - Empareja repartidores mediante `normalizeDriverKey()` / `findMatchingDriver()` (sin importar tildes, mayúsculas o guiones bajos) para evitar duplicados entre altas desde la web y envíos desde la APK.
   - Si el repartidor no existía aún en el mapa, se auto-registra con su nombre legible, vehículo y cocina base, y reactiva su estado a `disponible` cuando reanuda turno.

---

## 📦 Pedidos Asignados y Notificaciones a la APK

**Cómo se usa:** en el mapa, botón **📦 Asignar** en la lista de repartidores, **📦 Asignar pedido** en la ficha del repartidor, o **Asignar Pedido** en la tarjeta del código postal. Se rellena nº de pedido o cliente (opcional), dirección de entrega y una nota (opcional). Si antes se buscó la dirección en el buscador, se propone sola.

**Cómo viaja el aviso (sin Firebase):**

```
[Mapa] --POST /api/orders--> [traccar_bridge.js en Render] <--GPS cada 10s-- [APK]
                                     |  responde al envío de GPS con los pedidos de ese repartidor
                                     v
                         [APK] notificación con sonido + botones Recibido / Navegar / Entregado
                                     |  GET /api/orders/ack?id=&driverId=&status=sent|received|delivered
                                     v
                         [Mapa] ve el estado (MQTT ORDER_STATUS + consulta /api/orders cada 10s)
```

- **Estados:** `pending` (en el servidor) → `sent` (llegó al móvil) → `received` (el repartidor pulsó Recibido) → `delivered`. También `cancelled` (botón **Cancelar pedido** en el mapa; a la APK le llega un aviso de cancelación).
- **Rutas del servidor:** `POST /api/orders`, `GET /api/orders`, `GET /api/orders/ack`, `GET /api/orders/cancel`. El envío de GPS de la APK (`source=apk_custom`) recibe JSON `{ ok, orders, cancelled }`; Traccar Client sigue recibiendo `OK`.
- **Limitaciones:**
  - Solo llega si el repartidor tiene el **turno iniciado** en la APK (el aviso se queda guardado y llega al iniciarlo).
  - Los pedidos se guardan **en memoria** en Render: un reinicio o despliegue del servidor los borra (la APK conserva los que ya recibió).
  - Las rutas de pedidos **no tienen contraseña**, como el resto del servidor (ver plan de seguridad pendiente).
- **APK:** el código está en `android-apk/.../Orders.kt` (almacén local, notificaciones, sincronización y botones) y la tarjeta **📦 Pedidos asignados** en `MainActivity.kt`.

---

## ⚙️ Compilación Automática del APK (GitHub Actions)

- Workflow: [`.github/workflows/build-apk.yml`](.github/workflows/build-apk.yml)
- Se ejecuta automáticamente en cada `push` que toque `android-apk/**` o el propio workflow (o manualmente con `workflow_dispatch`).
- **Configuración actual (importante):** usa **JDK 17 (`temurin`)**, el **Android SDK preinstalado** en `ubuntu-latest` (`$ANDROID_HOME`, instalando `platform-tools`, `platforms;android-34`, `build-tools;34.0.0` y escribiendo `android-apk/local.properties`) y **Gradle 8.7** (`gradle assembleDebug --no-daemon`).
  - *Nota histórica:* se eliminó `android-actions/setup-android@v3` porque fallaba a los ~15 segundos en `ubuntu-latest`. No volver a usar `@v3`.
- **Dónde descargar el APK:** GitHub → pestaña **Actions** → **Build Control Delivery Repartidor APK** → última ejecución en verde → **Artifacts** → **`ControlDeliveryRepartidor-APK`** (contiene `ControlDeliveryRepartidor.apk`).

---

## ☁️ Notas sobre Render (Plan Gratuito)

- En el panel de Render aparece el aviso informativo:
  > *"Your free instance will spin down with inactivity, which can delay requests by 50 seconds or more"*
- **No es un error.** Render suspende la instancia tras **15 minutos sin tráfico**.
- Mientras haya repartidores enviando GPS o el mapa abierto en algún navegador (cada 10s), **no se duerme**.
- Para evitar el retardo de ~50s en el primer ping tras horas sin uso, configurar un monitor gratuito en **UptimeRobot** (o **cron-job.org**) cada **5 minutos** apuntando a `https://traccar-bridge.onrender.com/health`.

### ⏰ Mantener Render activo con UptimeRobot (paso a paso)

UptimeRobot visita el puente cada 5 minutos. Como Render solo se duerme tras **15 minutos** sin tráfico, el servidor no llega a suspenderse nunca. Además, UptimeRobot avisa por correo si el servidor deja de responder.

1. Entrar en **https://uptimerobot.com** → **Register for FREE** y crear la cuenta con un correo de la empresa (confirmar el correo).
2. En el panel pulsar **+ New monitor** (o *Add New Monitor*).
3. **Monitor type:** `HTTP(s)` (*HTTP / website monitoring*).
4. **Friendly Name:** `Control Delivery - Servidor GPS`.
5. **URL:** `https://traccar-bridge.onrender.com/health`. Es un endpoint ligero del puente (`traccar_bridge.js`) que responde `{"status":"ok", ...}`.
6. **Monitoring Interval:** `5 minutes` (el mínimo del plan gratuito, menor que los 15 min de Render).
7. **Alert Contacts:** marcar el correo del responsable.
8. **Create Monitor**. En unos minutos debe aparecer en verde (**Up**).

**Comprobación:** abrir `https://traccar-bridge.onrender.com/health` en el navegador. Debe responder al instante, y en **Render → Logs** deben verse visitas cada 5 min.

**A tener en cuenta:**
- El plan gratuito de Render incluye unas **750 h/mes**, suficientes para **un solo** servicio encendido 24/7 (un mes tiene como máximo 744 h). Si hay otros servicios gratuitos encendidos en la misma cuenta, las horas no alcanzan.
- UptimeRobot evita que el servidor se duerma, pero **no evita los reinicios** (cada deploy reinicia el puente y vacía su memoria). La lista se rellena con el siguiente ping de cada repartidor.
- Conviene revisar las condiciones de uso comercial de los planes gratuitos. Con un plan de pago de Render (*Starter*) el servicio no se duerme y UptimeRobot solo sirve para recibir avisos.
- La explicación para el cliente está en [guia_cliente.pdf](guia_cliente.pdf) (fuente editable: [guia_cliente.html](guia_cliente.html)).
- Cuando cambies [traccar_bridge.js](traccar_bridge.js), verifica en Render (**Events / Deploys**) que se haya desplegado el último commit de `main` (o pulsa **Manual Deploy → Deploy latest commit** si Auto-Deploy estuviera desactivado).

---

## 🧑‍💻 Guía Rápida para Continuar en Otro Ordenador

1. **Sincronizar el código antes de trabajar:**
   ```powershell
   git pull origin main
   ```
   *(En equipos Windows donde `git` no esté en el `PATH`, buscarlo en `"$env:LOCALAPPDATA\Programs\Git\bin\git.exe"`).*
2. **Qué recordar si retomas con un asistente / IA:**
   - Todo el flujo APK → Render → Mapa vive en `android-apk/`, `traccar_bridge.js`, `app.js`, `index.html` y `.github/workflows/build-apk.yml`.
   - La app Android está diseñada para ser ultra simple para el repartidor: identificación (nombre, vehículo, cocina) + **2 botones** (Turno cada 10s / Forzar actualización).
   - No es necesario instalar Android Studio localmente para generar el APK: basta con subir los cambios de `android-apk/` a `main` y descargarlo desde **GitHub Actions**.
3. **Al trabajar en computadoras públicas o universitarias:**
   - Autenticarse con GitHub usando la ventana del navegador de Git Credential Manager (nunca pegar tokens o contraseñas en archivos ni chats).
   - Al terminar, cerrar sesión de GitHub/Render en el navegador y borrar credenciales locales de Windows (`git credential-manager` / Administrador de credenciales).


