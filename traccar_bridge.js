/**
 * PUENTE DE CONEXIÓN TRACCAR -> MAPA CENTRAL DE REPARTO
 * ----------------------------------------------------
 * Este servidor recibe las peticiones HTTP (GET y POST) que envía la app "Traccar Client"
 * desde los móviles de los repartidores y las retransmite instantáneamente
 * al canal MQTT del mapa en tiempo real.
 */

const http = require('http');
const url = require('url');
const querystring = require('querystring');
const mqtt = require('mqtt');

const PORT = process.env.PORT || 5055;
const MQTT_BROKER = process.env.MQTT_BROKER || 'mqtt://broker.emqx.io:1883';
const MQTT_TOPIC = 'madrid_fleet_sync_channel_v1/events';

console.log('==================================================');
console.log('🚀 Iniciando Puente Traccar GPS -> Control Delivery');
console.log('==================================================');

// Conexión al Broker MQTT
const mqttClient = mqtt.connect(MQTT_BROKER, {
  clientId: 'traccar_bridge_' + Math.random().toString(16).substring(2, 8),
  keepalive: 30,
  reconnectPeriod: 3000
});

mqttClient.on('connect', () => {
  console.log(`✅ Conectado exitosamente al broker MQTT (${MQTT_BROKER})`);
  console.log(`📡 Retransmitiendo al canal: ${MQTT_TOPIC}`);
});

mqttClient.on('error', (err) => {
  console.warn('⚠️ Error de conexión MQTT:', err.message);
});

let totalPingsReceived = 0;
const lastDriverUpdates = {};

/**
 * Normaliza la carga útil de batería a porcentaje entero (0-100) o null.
 */
function parseBatteryPercent(rawBattery) {
  if (rawBattery === undefined || rawBattery === null || rawBattery === '') return null;
  if (typeof rawBattery === 'object' && rawBattery.level !== undefined) {
    const lvl = parseFloat(rawBattery.level);
    if (isNaN(lvl) || lvl < 0) return null;
    return lvl <= 1 ? Math.round(lvl * 100) : Math.round(lvl);
  }
  const num = parseFloat(rawBattery);
  if (isNaN(num) || num < 0) return null;
  return (num > 0 && num <= 1) ? Math.round(num * 100) : Math.round(num);
}

/**
 * Normaliza un identificador o nombre de repartidor a slug consistente sin tildes.
 */
function normalizeDriverId(raw) {
  return (raw || '')
    .toString()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/**
 * Extrae una o más posiciones GPS normalizadas desde peticiones OsmAnd (GET/POST)
 * o JSON moderno de Traccar Client v9+ (flutter_background_geolocation).
 */
function extractNormalizedLocations(queryData, bodyData) {
  const results = [];
  const items = Array.isArray(bodyData) ? bodyData : [null];

  for (const item of items) {
    const merged = item && typeof item === 'object'
      ? { ...queryData, ...item }
      : { ...queryData, ...(bodyData && typeof bodyData === 'object' && !Array.isArray(bodyData) ? bodyData : {}) };

    const rawIdentifier = (
      merged.id ||
      merged.deviceid ||
      merged.deviceId ||
      merged.device_id ||
      merged.uniqueId ||
      merged.driverId ||
      ''
    ).toString().trim();

    const rawId = normalizeDriverId(rawIdentifier);
    if (!rawId) continue;

    const driverName = (merged.name || merged.driverName || '').toString().trim();
    const vehicle = (merged.vehicle || '').toString().trim();
    const kitchenId = (merged.kitchenId || merged.kitchen || '').toString().trim().toLowerCase();
    const forced = merged.forced === 'true' || merged.forced === true;

    // Formato moderno Traccar Client (v9+): { device_id, location: { coords: {...} } | [...] }
    if (merged.location && typeof merged.location === 'object') {
      const locations = Array.isArray(merged.location) ? merged.location : [merged.location];
      for (const loc of locations) {
        const coords = (loc && loc.coords && typeof loc.coords === 'object') ? loc.coords : loc;
        if (!coords) continue;

        const lat = parseFloat(coords.latitude !== undefined ? coords.latitude : coords.lat);
        const lon = parseFloat(coords.longitude !== undefined ? coords.longitude : (coords.lon !== undefined ? coords.lon : coords.lng));
        if (isNaN(lat) || isNaN(lon)) continue;

        const rawSpeed = parseFloat(coords.speed);
        const speedKmh = (!isNaN(rawSpeed) && rawSpeed > 0) ? Math.round(rawSpeed * 3.6) : 0;
        const heading = Math.round(parseFloat(coords.heading !== undefined ? coords.heading : coords.bearing) || 0);
        const accuracy = Math.round(parseFloat(coords.accuracy) || 10);
        const battery = parseBatteryPercent(loc.battery !== undefined ? loc.battery : (merged.battery !== undefined ? merged.battery : merged.batt));

        results.push({
          driverId: rawId,
          driverName: driverName || rawIdentifier,
          vehicle,
          kitchenId,
          forced,
          lat,
          lon,
          speed: speedKmh,
          heading: heading < 0 ? 0 : heading,
          accuracy,
          battery,
          source: (merged.source || 'traccar_client').toString()
        });
      }
      continue;
    }

    // Formato clásico OsmAnd / Web Portal / APK simple
    const lat = parseFloat(merged.lat !== undefined ? merged.lat : merged.latitude);
    const lon = parseFloat(merged.lon !== undefined ? merged.lon : (merged.lng !== undefined ? merged.lng : merged.longitude));
    if (isNaN(lat) || isNaN(lon)) continue;

    const source = (merged.source || 'traccar_client').toString();
    const rawSpeed = parseFloat(merged.speed);
    let speedKmh = 0;
    if (!isNaN(rawSpeed) && rawSpeed > 0) {
      if (merged.speedUnit === 'kmh' || source === 'web_portal' || source === 'apk_custom') {
        speedKmh = Math.round(rawSpeed);
      } else if (merged.speedUnit === 'ms') {
        speedKmh = Math.round(rawSpeed * 3.6);
      } else {
        // Traccar OsmAnd envía velocidad en nudos (knots): 1 knot = 1.852 km/h
        speedKmh = Math.round(rawSpeed * 1.852);
      }
    }

    const heading = Math.round(parseFloat(merged.bearing !== undefined ? merged.bearing : merged.heading) || 0);
    const accuracy = Math.round(parseFloat(merged.accuracy) || 8);
    const battery = parseBatteryPercent(merged.batt !== undefined ? merged.batt : merged.battery);

    results.push({
      driverId: rawId,
      driverName: driverName || rawIdentifier,
      vehicle,
      kitchenId,
      forced,
      lat,
      lon,
      speed: speedKmh,
      heading: heading < 0 ? 0 : heading,
      accuracy,
      battery,
      source
    });
  }

  return results;
}

// Servidor HTTP que escucha los envíos de la app Traccar Client (OsmAnd + JSON moderno) y el mapa central
const server = http.createServer((req, res) => {
  // Configurar cabeceras CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const parsedUrl = url.parse(req.url, true);
  const pathname = parsedUrl.pathname;

  // Endpoint ligero de salud para mantener Render despierto 24/7 (UptimeRobot / cron-job)
  if (pathname === '/health' || pathname === '/ping') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      status: 'ok',
      mqttConnected: !!(mqttClient && mqttClient.connected),
      activeDrivers: Object.keys(lastDriverUpdates).length,
      totalPingsReceived,
      uptimeSeconds: Math.round(process.uptime()),
      serverTime: Date.now()
    }));
    return;
  }

  // Endpoint JSON para que el mapa central sincronice repartidores activos al abrir o cada 10s
  if (pathname === '/api/drivers') {
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    res.end(JSON.stringify({
      ok: true,
      serverTime: Date.now(),
      totalPingsReceived,
      drivers: Object.values(lastDriverUpdates)
    }));
    return;
  }

  // Endpoint para pausar / finalizar turno de un repartidor desde la APK
  if (pathname === '/pause') {
    const driverId = normalizeDriverId(parsedUrl.query.id || parsedUrl.query.driverId || '');
    if (driverId) {
      if (lastDriverUpdates[driverId]) {
        lastDriverUpdates[driverId].isGpsActive = false;
        lastDriverUpdates[driverId].timestamp = Date.now();
      }
      if (mqttClient && mqttClient.connected) {
        mqttClient.publish(MQTT_TOPIC, JSON.stringify({
          type: 'GPS_PAUSED',
          driverId,
          timestamp: Date.now()
        }));
      }
      console.log(`🛑 [GPS PAUSED] Repartidor ${driverId.toUpperCase()} finalizó turno.`);
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('OK');
    return;
  }

  // 1. Endpoint para limpiar y reiniciar todas las ubicaciones
  if (pathname === '/reset' || parsedUrl.query.reset === '1' || parsedUrl.query.limpiar === '1') {
    const previousCount = Object.keys(lastDriverUpdates).length;
    for (const key in lastDriverUpdates) delete lastDriverUpdates[key];
    totalPingsReceived = 0;

    const resetPayload = {
      type: 'FLEET_RESET',
      source: 'traccar_client',
      timestamp: Date.now()
    };

    if (mqttClient && mqttClient.connected) {
      mqttClient.publish(MQTT_TOPIC, JSON.stringify(resetPayload));
      console.log('🧹 [Traccar Bridge] Emitida orden de limpieza FLEET_RESET al mapa central.');
    }

    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`
      <!DOCTYPE html>
      <html lang="es">
      <head>
        <meta charset="utf-8">
        <title>Ubicaciones Limpiadas</title>
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <style>
          body { font-family: system-ui, sans-serif; background: #0b111a; color: #fff; padding: 32px; max-width: 550px; margin: 0 auto; text-align: center; }
          .card { background: #182232; border: 1px solid #22c55e; border-radius: 12px; padding: 24px; margin-top: 24px; }
          a { display: inline-block; margin-top: 18px; padding: 10px 20px; background: #22c55e; color: #022c22; text-decoration: none; font-weight: bold; border-radius: 8px; }
        </style>
      </head>
      <body>
        <div class="card">
          <div style="font-size: 40px; margin-bottom: 8px;">🧹</div>
          <h2 style="color:#4ade80; margin:0 0 8px 0;">¡Ubicaciones Limpiadas con Éxito!</h2>
          <p style="color:#94a3b8; font-size:14px; margin:0;">
            Se han borrado los ${previousCount} repartidores anteriores en el servidor y se ha enviado la señal de limpieza al mapa central.
          </p>
          <a href="/">← Volver al Panel</a>
        </div>
      </body>
      </html>
    `);
    return;
  }

  // 2. Capturar cuerpo de la petición (para peticiones POST que envía Traccar Client)
  const bodyChunks = [];
  req.on('data', chunk => bodyChunks.push(chunk));
  req.on('end', () => {
    const rawBody = Buffer.concat(bodyChunks).toString();

    let bodyData = {};
    if (rawBody && rawBody.trim().length > 0) {
      const trimmed = rawBody.trim();
      try {
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
          bodyData = JSON.parse(trimmed);
        } else {
          bodyData = querystring.parse(trimmed);
        }
      } catch (e) {
        try {
          bodyData = querystring.parse(trimmed);
        } catch (e2) {}
      }
    }

    const locations = extractNormalizedLocations(parsedUrl.query, bodyData);

    // Si recibimos coordenadas válidas de Traccar (o del portal/APK)
    if (locations.length > 0) {
      for (const loc of locations) {
        totalPingsReceived++;

        const payload = {
          type: 'GPS_UPDATE',
          driverId: loc.driverId,
          driverName: loc.driverName || undefined,
          vehicle: loc.vehicle || undefined,
          kitchenId: loc.kitchenId || undefined,
          forced: loc.forced || false,
          isGpsActive: true,
          lat: loc.lat,
          lon: loc.lon,
          accuracy: loc.accuracy,
          speed: loc.speed,
          heading: loc.heading,
          battery: loc.battery,
          timestamp: Date.now(),
          source: loc.source
        };

        const prev = lastDriverUpdates[loc.driverId];
        lastDriverUpdates[loc.driverId] = {
          ...payload,
          driverName: loc.driverName || (prev && prev.driverName) || loc.driverId,
          vehicle: loc.vehicle || (prev && prev.vehicle) || '',
          kitchenId: loc.kitchenId || (prev && prev.kitchenId) || '',
          timeStr: new Date().toLocaleTimeString()
        };

        if (mqttClient && mqttClient.connected) {
          mqttClient.publish(MQTT_TOPIC, JSON.stringify(payload));
          console.log(`📍 [GPS OK] 🛵 ${loc.driverId.toUpperCase()} (${req.method}/${loc.source}): Lat ${loc.lat.toFixed(5)}, Lon ${loc.lon.toFixed(5)} | Vel ${loc.speed} km/h | Bat ${loc.battery !== null ? loc.battery + '%' : 'N/A'}`);
        } else {
          console.warn(`⚠️ [GPS] Recibido ${loc.driverId} pero MQTT está reconectando...`);
        }
      }

      // Respuesta obligatoria para Traccar Client
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('OK');
      return;
    }

    // Si abren la URL desde el navegador para consultar el estado
    const now = Date.now();
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    const driversListHtml = Object.keys(lastDriverUpdates).length > 0
      ? Object.entries(lastDriverUpdates).map(([id, d]) => {
          const ageSec = Math.max(0, Math.round((now - d.timestamp) / 1000));
          const statusIcon = d.isGpsActive === false ? '🛑' : (ageSec <= 25 ? '🟢' : (ageSec <= 60 ? '🟡' : '🔴'));
          const displayName = d.driverName || id.toUpperCase();
          return `
          <li style="margin-bottom:8px;">
            ${statusIcon} <b>🛵 ${displayName}:</b> Lat ${d.lat.toFixed(4)}, Lon ${d.lon.toFixed(4)} |
            ⚡ ${d.speed} km/h | 🎯 ±${d.accuracy}m | 🔋 ${d.battery !== null ? d.battery + '%' : '--'} | ⏱️ hace ${ageSec}s (${d.timeStr})
          </li>
        `;
        }).join('')
      : '<li>Ningún repartidor ha emitido aún.</li>';

    res.end(`
      <!DOCTYPE html>
      <html lang="es">
      <head>
        <meta charset="utf-8">
        <meta http-equiv="refresh" content="10">
        <title>Puente Traccar - Central de Reparto</title>
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <style>
          body { font-family: system-ui, sans-serif; background: #0b111a; color: #fff; padding: 24px; max-width: 650px; margin: 0 auto; line-height: 1.5; }
          .card { background: #182232; border: 1px solid #334155; border-radius: 12px; padding: 20px; margin-top: 16px; }
          h1 { color: #22c55e; font-size: 22px; margin-bottom: 4px; }
          code { background: #0f172a; padding: 3px 8px; border-radius: 6px; color: #38bdf8; font-family: monospace; }
          .badge { display: inline-block; padding: 4px 10px; border-radius: 20px; font-size: 12px; font-weight: bold; background: rgba(34, 197, 94, 0.2); color: #4ade80; border: 1px solid #22c55e; }
          ul { padding-left: 20px; }
        </style>
      </head>
      <body>
        <h1>📡 Servidor Puente Traccar Activo</h1>
        <p><span class="badge">ONLINE</span> Conectado con el mapa de entrega en vivo (auto-actualiza cada 10s).</p>

        <div class="card">
          <h3>Configuración Forzada cada 10s en "Traccar Client" (APK):</h3>
          <p><b>URL del Servidor:</b> <code>https://traccar-bridge.onrender.com</code></p>
          <p><b>Identificador de dispositivo:</b> El nombre del repartidor (ej: <code>jeferson</code>, <code>javier</code>, <code>carlos</code>)</p>
          <p><b>Intervalo:</b> <code>10</code> seg | <b>Distancia:</b> <code>0</code> m | <b>Ángulo:</b> <code>0</code> °</p>
        </div>

        <div class="card">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <h3 style="margin:0;">Repartidores activos (${Object.keys(lastDriverUpdates).length}):</h3>
            <a href="/reset" onclick="return confirm('¿Limpiar todas las ubicaciones y repartidores anteriores?')" style="background:#ef4444; color:#fff; padding:6px 12px; border-radius:6px; font-size:12px; font-weight:bold; text-decoration:none;">🧹 Limpiar Ubicaciones</a>
          </div>
          <ul>${driversListHtml}</ul>
          <p style="font-size: 12px; color: #94a3b8;">Total de señales GPS procesadas: <b>${totalPingsReceived}</b></p>
        </div>
      </body>
      </html>
    `);
  });
});

server.listen(PORT, () => {
  console.log(`🎯 Servidor HTTP escuchando en el puerto ${PORT}`);
});
