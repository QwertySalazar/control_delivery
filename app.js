/**
 * MAPA INTERACTIVO DE CÓDIGOS POSTALES DE MADRID
 * Lógica principal con Leaflet.js
 * Soporta búsqueda de CP, Callejero, CPs Vecinos y Búsqueda por Dirección con Detección de Frontera
 */

document.addEventListener('DOMContentLoaded', () => {
  const start = () => {
    try {
      initApp();
    } catch (err) {
      showFatalError('Error en inicialización: ' + err.message + '\n' + err.stack);
    }
  };
  // El mapa (y la conexión en vivo con los repartidores) solo arranca tras introducir el PIN
  if (typeof window.requireMapPin === 'function') {
    window.requireMapPin(start);
  } else {
    showFatalError('No se pudo cargar la pantalla de acceso (auth_gate.js).');
  }
});

function showFatalError(msg) {
  const div = document.createElement('div');
  div.style = 'position:fixed;top:0;left:0;right:0;z-index:999999;background:#b91c1c;color:#fff;padding:20px;font-size:16px;white-space:pre-wrap;box-shadow:0 10px 30px rgba(0,0,0,0.8);';
  div.innerHTML = '<b>ERROR FATAL:</b><br>' + msg;
  document.body.appendChild(div);
  console.error(msg);
}

function initApp() {
  // Paleta de colores armónicos para diferenciar códigos postales
  const COLOR_PALETTE = [
    '#38bdf8', '#818cf8', '#a78bfa', '#c084fc', '#e879f9',
    '#f472b6', '#fb7185', '#f87171', '#fb923c', '#fbbf24',
    '#facc15', '#a3e635', '#4ade80', '#34d399', '#2dd4bf',
    '#22d3ee', '#60a5fa', '#6366f1', '#4f46e5', '#0284c7'
  ];

  function getCpColor(cp) {
    if (!cp) return '#3b82f6';
    const str = String(cp).trim();
    if (typeof CP_TO_KITCHEN_ASSIGNMENT !== 'undefined') {
      const assignedKid = CP_TO_KITCHEN_ASSIGNMENT[str];
      if (assignedKid === 'fuencarral') {
        return '#f59e0b'; // Ámbar / Dorado Fuencarral
      }
      if (assignedKid === 'alcorcon') {
        return '#10b981'; // Verde Esmeralda Alcorcón
      }
      if (assignedKid === 'norte') {
        return '#3b82f6'; // Azul Cocina Norte / Centro
      }
    }
    return '#3b82f6'; // Azul Madrid Capital (Norte / Centro)
  }

  // --- Capas Base de Mapas (100% libres, sin API Key ni marcas de agua) ---
  const tileLayers = {
    dark: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
      attribution: 'Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ',
      maxNativeZoom: 16,
      maxZoom: 19
    }),
    light: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
      attribution: 'Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ',
      maxNativeZoom: 16,
      maxZoom: 19
    }),
    streets: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', {
      attribution: 'Tiles &copy; Esri &mdash; Callejero',
      maxNativeZoom: 18,
      maxZoom: 19
    }),
    satellite: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      attribution: 'Tiles &copy; Esri &mdash; Ortofoto',
      maxNativeZoom: 18,
      maxZoom: 19
    }),
    ign: L.tileLayer('https://www.ign.es/wmts/ign-base?service=WMTS&request=GetTile&version=1.0.0&Format=image/png&layer=IGNBaseTodo&style=default&tilematrixset=GoogleMapsCompatible&TileMatrix={z}&TileRow={y}&TileCol={x}', {
      attribution: '&copy; Instituto Geográfico Nacional de España',
      maxNativeZoom: 18,
      maxZoom: 19
    })
  };

  // Inicializar mapa centrado en Madrid (Puerta del Sol)
  const MADRID_CENTER = [40.4168, -3.7038];
  const map = L.map('map', {
    center: MADRID_CENTER,
    zoom: 12,
    layers: [tileLayers.dark],
    zoomControl: false
  });

  // Reubicar zoom control abajo a la derecha
  L.control.zoom({ position: 'bottomright' }).addTo(map);

  // Estado global de la aplicación (89 CPs de Reparto Activos)
  let currentScope = 'area'; // 'area' | 'norte' | 'fuencarral' | 'alcorcon' | 'capital'
  let allFeatures = [];        // Los 89 códigos postales activos
  let capitalFeatures = [];    // Los 54 códigos activos de Madrid Capital
  let norteFeatures = [];      // Los 38 códigos de Cocina Norte
  let fuencarralFeatures = []; // Los 16 códigos de Cocina Fuencarral
  let alcorconFeatures = [];   // Los 35 códigos de Cocina Alcorcón
  let activeGeoJsonLayer = null;
  let cpLayerIndex = {};     // cp -> array de capas L.Polygon
  let cpDataIndex = {};      // cp -> objeto con metadatos
  let cpNeighbors = {};      // cp -> array de CPs vecinos
  let activeTenueLayers = []; // Capas que están alumbradas tenuemente (frontera)
  let activeAddressMarker = null; // Marcador en el mapa para direcciones encontradas
  let lastSearchedAddress = null; // { name, lat, lon, cp } de la última dirección buscada (para asignar pedidos)
  let hoveredCp = null;
  let lockedCp = null;
  let activeSearchDebounce = null;

  // Capa para insignias numéricas de Código Postal en el mapa (xx / xxx)
  const cpLabelsLayerGroup = L.layerGroup().addTo(map);
  let cpLabelMarkers = {};
  let showCpLabels = localStorage.getItem('madrid_show_cp_labels') !== 'false';

  // --- Formateador de Código Postal Corto (xx / xxx) ---
  // Todos los CPs inician por 28; se extraen los 2 dígitos para Capital (01..55) o 3 para Comunidad (924, 220, etc.)
  function formatShortCp(cp) {
    if (!cp) return '';
    const str = String(cp).trim();
    if (str.startsWith('28')) {
      const after28 = str.slice(2);
      // Capital: si empieza por 0 y tiene 3 dígitos (ej: 28001 -> '001' -> '01', 28027 -> '027' -> '27')
      if (after28.startsWith('0') && after28.length === 3) {
        return after28.slice(1);
      }
      // Comunidad: 3 dígitos (ej: 28924 -> '924', 28220 -> '220')
      return after28;
    }
    return str;
  }

  // NUESTRAS 3 COCINAS OPERATIVAS (Ubicaciones fijas solicitadas)
  const COCINAS = [
    {
      id: 'norte',
      name: 'Cocina Norte',
      address: 'Av. de 25 de Septiembre, 8',
      cp: '28027',
      lat: 40.44456,
      lon: -3.62530,
      scope: 'capital',
      zona: 'San Blas-Canillejas (Salvador)',
      municipio: 'Madrid'
    },
    {
      id: 'fuencarral',
      name: 'Cocina Fuencarral',
      address: 'C/ Sangenjo, 29',
      cp: '28034',
      lat: 40.48554,
      lon: -3.69990,
      scope: 'capital',
      zona: 'Fuencarral-El Pardo (La Paz)',
      municipio: 'Madrid'
    },
    {
      id: 'alcorcon',
      name: 'Cocina Alcorcón',
      address: 'Plaza Príncipes de España, 2',
      cp: '28924',
      lat: 40.35099,
      lon: -3.81835,
      scope: 'comunidad',
      zona: 'Alcorcón (Parque Lisboa)',
      municipio: 'Alcorcón'
    }
  ];

  // =========================================================================
  // ASIGNACIÓN OPERATIVA DE CÓDIGOS POSTALES POR COCINA
  // =========================================================================
  const KITCHEN_ASSIGNED_ZONES = {
    norte: [
      // 34 CPs de Madrid Capital asignados a Cocina Norte / Centro (28023 desactivado, 28048 en Fuencarral)
      '28001', '28002', '28003', '28004', '28005', '28006', '28007', '28008', '28009', '28010',
      '28012', '28013', '28014', '28015', '28016', '28017', '28018', '28022', '28027',
      '28028', '28030', '28031', '28032', '28033', '28037', '28038', '28042', '28043', '28045',
      '28046', '28051', '28052', '28053', '28055',
      // Códigos de Corredor del Henares asignados a Cocina Norte (Coslada, San Fernando y Paracuellos)
      '28821', '28822', '28823', '28830', '28860', '28861'
    ],
    fuencarral: [
      '28020', '28029', '28034', '28035', '28036', '28039', '28040', '28048', '28049', '28050',
      '28100', '28108', '28109', '28701', '28702', '28703'
    ],
    alcorcon: [
      '28670', '28922', '28223', '28011', '28019', '28047', '28024', '28025', '28026',
      '28041', '28044', '28054', '28925', '28923', '28921', '28924', '28918', '28919',
      '28021', '28916', '28912', '28913', '28911', '28907', '28903', '28914', '28932',
      '28933', '28931', '28937', '28936', '28934', '28938', '28935', '28942'
    ]
  };

  // Mapa rápido de búsqueda: CP -> 'norte' | 'fuencarral' | 'alcorcon'
  const CP_TO_KITCHEN_ASSIGNMENT = {};
  Object.entries(KITCHEN_ASSIGNED_ZONES).forEach(([kid, cps]) => {
    cps.forEach(cp => {
      CP_TO_KITCHEN_ASSIGNMENT[cp] = kid;
    });
  });

  // Códigos desactivados permanentemente (no operan con ninguna cocina)
  const DEACTIVATED_CPS = new Set(['28023']);

  // Códigos de Madrid Capital Activos (54 CPs: 28001 al 28055, excluyendo 28023 desactivado)
  const MADRID_CAPITAL_CPS = new Set(
    Array.from({ length: 55 }, (_, i) => '28' + String(i + 1).padStart(3, '0'))
      .filter(cp => !DEACTIVATED_CPS.has(cp))
  );

  // Universo de Reparto Activo (91 CPs): Códigos asignados a nuestras 3 cocinas operativas
  const ACTIVE_DELIVERY_CPS = new Set([
    ...KITCHEN_ASSIGNED_ZONES.norte,
    ...KITCHEN_ASSIGNED_ZONES.fuencarral,
    ...KITCHEN_ASSIGNED_ZONES.alcorcon
  ].filter(cp => !DEACTIVATED_CPS.has(cp)));

  const cocinasLayerGroup = L.layerGroup().addTo(map);
  const kitchenMarkers = {};

  // Flota de Repartidores
  const driversLayerGroup = L.layerGroup().addTo(map);
  const driverMarkers = {};
  let currentOptimalDriver = null;

  // Elementos DOM
  const giantHud = document.getElementById('giant-cp-hud');
  const giantCpNumber = document.getElementById('giant-cp-number');
  const hudZoneName = document.getElementById('hud-zone-name');
  const hudMunicipality = document.getElementById('hud-municipality');
  const hudZoneType = document.getElementById('hud-zone-type');
  const hudStatusDot = document.getElementById('hud-status-dot');
  const hudFrontierBanner = document.getElementById('hud-frontier-banner');
  const hudFrontierText = document.getElementById('hud-frontier-text');
  const hudKitchenCard = document.getElementById('hud-kitchen-card');
  const hudKitchenName = document.getElementById('hud-kitchen-name');
  const hudKitchenDistBadge = document.getElementById('hud-kitchen-dist-badge');
  const hudKitchenAddress = document.getElementById('hud-kitchen-address');
  const hudKitchenGotoBtn = document.getElementById('hud-kitchen-goto-btn');
  const hudShowStreetsBtn = document.getElementById('hud-show-streets-btn');
  const hudShowStreetsText = document.getElementById('hud-show-streets-text');
  const hudShowStreetsBadge = document.getElementById('hud-show-streets-badge');
  const closeHudBtn = document.getElementById('close-hud-btn');
  const reopenHudBtn = document.getElementById('reopen-hud-btn');
  const reopenHudText = document.getElementById('reopen-hud-text');
  const toggleHudBtn = document.getElementById('toggle-hud-btn');
  const toggleCpLabelsBtn = document.getElementById('toggle-cp-labels-btn');
  const cpLabelsStatus = document.getElementById('cp-labels-status');
  const cursorTooltip = document.getElementById('cursor-cp-tooltip');
  const cursorCpLabel = document.getElementById('cursor-cp-label');
  const cursorZoneLabel = document.getElementById('cursor-zone-label');
  const cursorKitchenLabel = document.getElementById('cursor-kitchen-label');
  const copyCpBtn = document.getElementById('copy-cp-btn');
  const zoomToCpBtn = document.getElementById('zoom-to-cp-btn');
  const openStreetsBtn = document.getElementById('open-streets-btn');
  const toastMsg = document.getElementById('toast-msg');

  // Search DOM
  const searchInput = document.getElementById('search-cp-input');
  const searchDropdown = document.getElementById('search-dropdown');
  const clearSearchBtn = document.getElementById('clear-search-btn');

  // Sidebar DOM (Directorio de Códigos Postales)
  const sidebarDrawer = document.getElementById('sidebar-drawer');
  const sidebarList = document.getElementById('sidebar-list');
  const sidebarFilterInput = document.getElementById('sidebar-filter-input');
  const sidebarCountBadge = document.getElementById('sidebar-count-badge');
  const toggleSidebarBtn = document.getElementById('toggle-sidebar-btn');
  const closeSidebarBtn = document.getElementById('close-sidebar-btn');

  // Streets & Neighbors Drawer DOM
  const streetsDrawer = document.getElementById('streets-drawer');
  const streetsDrawerTitle = document.getElementById('streets-drawer-title');
  const closeStreetsBtn = document.getElementById('close-streets-btn');
  const toggleStreetsNavBtn = document.getElementById('toggle-streets-nav-btn');
  const tabStreetsBtn = document.getElementById('tab-streets-btn');
  const tabNeighborsBtn = document.getElementById('tab-neighbors-btn');
  const tabStreetsCount = document.getElementById('tab-streets-count');
  const tabNeighborsCount = document.getElementById('tab-neighbors-count');
  const tabStreetsContent = document.getElementById('tab-streets-content');
  const tabNeighborsContent = document.getElementById('tab-neighbors-content');
  const streetsFilterInput = document.getElementById('streets-filter-input');
  const streetsList = document.getElementById('streets-list');
  const neighborsList = document.getElementById('neighbors-list');
  const tabCocinasBtn = document.getElementById('tab-cocinas-btn');
  const tabCocinasContent = document.getElementById('tab-cocinas-content');
  const kitchensRankingList = document.getElementById('kitchens-ranking-list');
  let optimalRouteLine = null;

  // Scope Buttons (89 CPs de Reparto Activos)
  const scopeAreaBtn = document.getElementById('scope-area-btn');
  const scopeNorteBtn = document.getElementById('scope-norte-btn');
  const scopeFuencarralBtn = document.getElementById('scope-fuencarral-btn');
  const scopeAlcorconBtn = document.getElementById('scope-alcorcon-btn');
  const scopeCapitalBtn = document.getElementById('scope-capital-btn');

  // Cocinas Nav DOM
  const toggleCocinasBtn = document.getElementById('toggle-cocinas-btn');
  const cocinasDropdown = document.getElementById('cocinas-dropdown');

  // Repartidores DOM
  const toggleDriversBtn = document.getElementById('toggle-drivers-btn');
  const navDriversCount = document.getElementById('nav-drivers-count');
  const driversDrawer = document.getElementById('drivers-drawer');
  const closeDriversBtn = document.getElementById('close-drivers-btn');
  const driversCountBadge = document.getElementById('drivers-count-badge');
  const driversList = document.getElementById('drivers-list');
  const toggleAddDriverForm = document.getElementById('toggle-add-driver-form');
  const addDriverForm = document.getElementById('add-driver-form');
  const driverInputName = document.getElementById('driver-input-name');
  const driverInputVehicle = document.getElementById('driver-input-vehicle');
  const driverInputKitchen = document.getElementById('driver-input-kitchen');
  const driverInputPhone = document.getElementById('driver-input-phone');
  const countFilterAll = document.getElementById('count-filter-all');
  const countFilterDisponible = document.getElementById('count-filter-disponible');
  const countFilterReparto = document.getElementById('count-filter-reparto');
  const countFilterCocina = document.getElementById('count-filter-cocina');
  let currentDriverFilter = 'all';

  // HUD Driver DOM
  const hudDriverCard = document.getElementById('hud-driver-card');
  const hudDriverStatusBadge = document.getElementById('hud-driver-status-badge');
  const hudDriverName = document.getElementById('hud-driver-name');
  const hudDriverDist = document.getElementById('hud-driver-dist');
  const hudDriverInfo = document.getElementById('hud-driver-info');
  const hudAssignDriverBtn = document.getElementById('hud-assign-driver-btn');
  const hudLocateDriverBtn = document.getElementById('hud-locate-driver-btn');

  // Layer Picker Modal
  const layerPickerBtn = document.getElementById('layer-picker-btn');
  const layerPickerModal = document.getElementById('layer-picker-modal');

  // Status bottom bar
  const statsCpCount = document.getElementById('stats-cp-count');
  const statsHovered = document.getElementById('stats-hovered');

  // --- Normalizador de coordenadas GeoJSON (evita array flattening) ---
  function fixFeatureCoordinates(feature) {
    if (!feature || !feature.geometry || !feature.geometry.coordinates) return;
    const geom = feature.geometry;
    if (geom.type === 'Polygon') {
      if (Array.isArray(geom.coordinates[0]) && typeof geom.coordinates[0][0] === 'number') {
        geom.coordinates = [geom.coordinates];
      }
    } else if (geom.type === 'MultiPolygon') {
      geom.coordinates = geom.coordinates.map(poly => {
        if (Array.isArray(poly) && Array.isArray(poly[0]) && typeof poly[0][0] === 'number') {
          return [poly];
        }
        return poly;
      });
    }
  }

  // --- Carga de Datos GeoJSON (89 Códigos Postales Activos de Reparto) ---
  function loadData() {
    if (window.MADRID_GEOJSON && window.MADRID_GEOJSON.features) {
      // Filtrar ÚNICAMENTE las 89 zonas activas: Norte (38 CPs) + Fuencarral (16 CPs) + Alcorcón (35 CPs)
      // Excluir todos los códigos desactivados (ej: 28023) y códigos generales no asignados
      allFeatures = window.MADRID_GEOJSON.features.filter(f => {
        const cp = f.properties && f.properties.cp ? String(f.properties.cp).trim() : null;
        if (!cp || DEACTIVATED_CPS.has(cp)) return false;
        return ACTIVE_DELIVERY_CPS.has(cp);
      });
      allFeatures.forEach(fixFeatureCoordinates);
    }

    capitalFeatures = allFeatures.filter(f => {
      const cp = f.properties && f.properties.cp;
      return cp && MADRID_CAPITAL_CPS.has(String(cp).trim());
    });

    norteFeatures = allFeatures.filter(f => {
      const cp = f.properties && f.properties.cp;
      return cp && KITCHEN_ASSIGNED_ZONES.norte.includes(String(cp).trim());
    });

    fuencarralFeatures = allFeatures.filter(f => {
      const cp = f.properties && f.properties.cp;
      return cp && KITCHEN_ASSIGNED_ZONES.fuencarral.includes(String(cp).trim());
    });

    alcorconFeatures = allFeatures.filter(f => {
      const cp = f.properties && f.properties.cp;
      return cp && KITCHEN_ASSIGNED_ZONES.alcorcon.includes(String(cp).trim());
    });

    renderCurrentScope();
  }

  // --- Algoritmo de Detección de Vecinos / Zonas Limítrofes ---
  function computeCpNeighbors(features) {
    const neighbors = {};
    const cpPoints = {};
    const cpBBoxes = {};

    features.forEach(f => {
      const cp = f.properties.cp;
      if (!cpPoints[cp]) {
        cpPoints[cp] = [];
        cpBBoxes[cp] = { minX: 999, maxX: -999, minY: 999, maxY: -999 };
        neighbors[cp] = new Set();
      }

      function collectPoints(arr) {
        if (Array.isArray(arr[0])) {
          arr.forEach(collectPoints);
        } else {
          const x = arr[0], y = arr[1]; // [lon, lat]
          cpPoints[cp].push([x, y]);
          const bb = cpBBoxes[cp];
          if (x < bb.minX) bb.minX = x;
          if (x > bb.maxX) bb.maxX = x;
          if (y < bb.minY) bb.minY = y;
          if (y > bb.maxY) bb.maxY = y;
        }
      }
      collectPoints(f.geometry.coordinates);
    });

    const cps = Object.keys(cpPoints);
    for (let i = 0; i < cps.length; i++) {
      const cp1 = cps[i];
      const bb1 = cpBBoxes[cp1];
      const pts1 = cpPoints[cp1];

      for (let j = i + 1; j < cps.length; j++) {
        const cp2 = cps[j];
        const bb2 = cpBBoxes[cp2];

        // Verificar solapamiento de bounding boxes con margen de ~150 metros (0.0015 deg)
        const margin = 0.0015;
        if (bb1.maxX + margin < bb2.minX || bb1.minX - margin > bb2.maxX ||
            bb1.maxY + margin < bb2.minY || bb1.minY - margin > bb2.maxY) {
          continue;
        }

        let isNeighbor = false;
        const pts2 = cpPoints[cp2];
        const step1 = Math.max(1, Math.floor(pts1.length / 40));
        const step2 = Math.max(1, Math.floor(pts2.length / 40));

        for (let a = 0; a < pts1.length; a += step1) {
          const p1 = pts1[a];
          for (let b = 0; b < pts2.length; b += step2) {
            const p2 = pts2[b];
            const dx = p1[0] - p2[0];
            const dy = p1[1] - p2[1];
            if ((dx * dx + dy * dy) < 0.000006) { // ~240m de proximidad
              isNeighbor = true;
              break;
            }
          }
          if (isNeighbor) break;
        }

        if (isNeighbor) {
          neighbors[cp1].add(cp2);
          neighbors[cp2].add(cp1);
        }
      }
    }

    const result = {};
    for (const cp in neighbors) {
      result[cp] = Array.from(neighbors[cp]).sort();
    }
    return result;
  }

  // --- Estilos de Polígonos de Reparto (Pintados al mismo tiempo por Cocina) ---
  function getStyle(feature) {
    const cp = feature.properties ? feature.properties.cp : null;
    const str = cp ? String(cp).trim() : '';
    const assignedKid = (typeof CP_TO_KITCHEN_ASSIGNMENT !== 'undefined') ? CP_TO_KITCHEN_ASSIGNMENT[str] : null;

    if (assignedKid === 'fuencarral') {
      // 🟡 Cocina Fuencarral (15 CPs): Ámbar / Dorado intenso
      return {
        fillColor: '#f59e0b',
        weight: 2.2,
        opacity: 0.95,
        color: '#fbbf24',
        dashArray: '',
        fillOpacity: 0.62
      };
    } else if (assignedKid === 'alcorcon') {
      // 🟢 Cocina Alcorcón (35 CPs): Verde Esmeralda intenso
      return {
        fillColor: '#10b981',
        weight: 2.2,
        opacity: 0.95,
        color: '#34d399',
        dashArray: '',
        fillOpacity: 0.62
      };
    } else {
      // 🔵 Cocina Norte (40 CPs - Resto Capital + Coslada/San Fernando): Azul Índigo vivo
      return {
        fillColor: '#3b82f6',
        weight: 2.0,
        opacity: 0.95,
        color: '#60a5fa',
        dashArray: '',
        fillOpacity: 0.52
      };
    }
  }

  const HOVER_STYLE = {
    weight: 3.5,
    color: '#ffffff',
    fillOpacity: 0.85
  };

  const DIMMED_STYLE = {
    fillOpacity: 0.12,
    weight: 1,
    opacity: 0.35
  };

  const LOCKED_STYLE = {
    weight: 4,
    color: '#facc15',
    fillOpacity: 0.92
  };

  // ESTILO TENUE PARA ZONAS FRONTERIZAS O VECINAS
  const TENUE_BORDER_STYLE = {
    fillColor: '#f59e0b',
    fillOpacity: 0.28,
    color: '#fbbf24',
    weight: 3,
    dashArray: '6, 6'
  };

  // --- Renderizar Capa en el Mapa ---
  function renderCurrentScope() {
    if (activeGeoJsonLayer) {
      map.removeLayer(activeGeoJsonLayer);
    }
    clearTenueHighlights();

    cpLayerIndex = {};
    cpDataIndex = {};

    let featuresToRender;
    if (currentScope === 'norte') {
      featuresToRender = norteFeatures;
    } else if (currentScope === 'fuencarral') {
      featuresToRender = fuencarralFeatures;
    } else if (currentScope === 'alcorcon') {
      featuresToRender = alcorconFeatures;
    } else if (currentScope === 'capital') {
      featuresToRender = capitalFeatures;
    } else {
      // 'area': Toda el área metropolitana de reparto activa (90 CPs al mismo tiempo)
      featuresToRender = allFeatures;
    }

    const geojsonData = {
      type: 'FeatureCollection',
      features: featuresToRender
    };

    // Calcular vecinos para este alcance
    cpNeighbors = computeCpNeighbors(featuresToRender);

    activeGeoJsonLayer = L.geoJSON(geojsonData, {
      style: getStyle,
      onEachFeature: (feature, layer) => {
        const cp = feature.properties.cp;
        if (!cpLayerIndex[cp]) {
          cpLayerIndex[cp] = [];
          cpDataIndex[cp] = feature.properties;
        }
        cpLayerIndex[cp].push(layer);

        // Eventos interactivos del mouse
        layer.on({
          mouseover: (e) => onPolygonMouseOver(cp, e),
          mouseout: (e) => onPolygonMouseOut(cp, e),
          mousemove: (e) => onPolygonMouseMove(e),
          click: (e) => onPolygonClick(cp, e)
        });
      }
    }).addTo(map);

    const bounds = activeGeoJsonLayer.getBounds();
    if (bounds.isValid()) {
      map.flyToBounds(bounds, { padding: [25, 25], duration: 1.0 });
    }

    if (currentScope === 'norte') {
      if (statsCpCount) statsCpCount.textContent = '38 Códigos Postales (Cocina Norte / Este)';
    } else if (currentScope === 'fuencarral') {
      if (statsCpCount) statsCpCount.textContent = '16 Códigos Postales (Cocina Fuencarral)';
    } else if (currentScope === 'alcorcon') {
      if (statsCpCount) statsCpCount.textContent = '35 Códigos Postales (Cocina Alcorcón)';
    } else if (currentScope === 'capital') {
      if (statsCpCount) statsCpCount.textContent = '54 Códigos Postales (Madrid Capital)';
    } else {
      if (statsCpCount) statsCpCount.textContent = '89 Códigos Postales Activos (Norte + Fuencarral + Alcorcón)';
    }

    populateSidebar();
    resetHud();
    renderKitchenMarkers();
    renderDriverMarkers();
    renderDriversDrawer(currentDriverFilter);
    renderCpLabels();
  }

  // --- Manejadores de Eventos del Ratón ---

  function onPolygonMouseOver(cp, e) {
    if (hoveredCp === cp) return;
    hoveredCp = cp;

    const data = cpDataIndex[cp];
    if (!data) return;

    highlightCp(cp);
    updateGiantHud(data, false);

    const shortCp = formatShortCp(cp);
    cursorCpLabel.innerHTML = `${cp} <span style="color:#38bdf8; font-size:10px; font-weight:700;">#${shortCp}</span>`;
    cursorZoneLabel.textContent = data.zona.split('(')[0].trim() || data.municipio;
    if (cursorKitchenLabel) {
      const assignedKid = CP_TO_KITCHEN_ASSIGNMENT[cp];
      if (assignedKid) {
        let assignedName = 'Cocina Norte';
        let assignedColor = '#60a5fa';
        if (assignedKid === 'fuencarral') {
          assignedName = 'Cocina Fuencarral';
          assignedColor = '#fbbf24';
        } else if (assignedKid === 'alcorcon') {
          assignedName = 'Cocina Alcorcón';
          assignedColor = '#34d399';
        }
        cursorKitchenLabel.innerHTML = `⭐ Asignado: <b>${assignedName}</b>`;
        cursorKitchenLabel.style.display = 'block';
        cursorKitchenLabel.style.color = assignedColor;
      } else {
        cursorKitchenLabel.style.display = 'none';
      }
    }
    cursorTooltip.classList.add('active');

    if (statsHovered) statsHovered.innerHTML = `Zona actual: <b>CP ${cp}</b>`;
  }

  function onPolygonMouseOut(cp, e) {
    if (hoveredCp === cp) {
      hoveredCp = null;
    }
    cursorTooltip.classList.remove('active');

    if (lockedCp) {
      highlightCp(lockedCp);
      updateGiantHud(cpDataIndex[lockedCp], true);
      if (statsHovered) statsHovered.innerHTML = `Seleccionado: <b>CP ${lockedCp}</b>`;
    } else {
      resetAllStyles();
      resetHud();
      if (statsHovered) statsHovered.innerHTML = 'Pasa el ratón sobre el mapa';
    }
  }

  function onPolygonMouseMove(e) {
    cursorTooltip.style.left = `${e.originalEvent.pageX + 15}px`;
    cursorTooltip.style.top = `${e.originalEvent.pageY - 20}px`;
  }

  function onPolygonClick(cp, e) {
    if (lockedCp === cp) {
      lockedCp = null;
      resetAllStyles();
      streetsDrawer.classList.add('collapsed');
      if (hoveredCp) {
        highlightCp(hoveredCp);
        updateGiantHud(cpDataIndex[hoveredCp], false);
      } else {
        resetHud();
      }
      return;
    }

    selectAndFocusCp(cp, true);
  }

  // --- Destacar Código Postal y Limpiar Resaltados Tenues ---
  function clearTenueHighlights() {
    activeTenueLayers.forEach(l => {
      if (activeGeoJsonLayer) activeGeoJsonLayer.resetStyle(l);
    });
    activeTenueLayers = [];
    if (hudFrontierBanner) hudFrontierBanner.classList.remove('visible');
  }

  function highlightCp(cp) {
    clearTenueHighlights();

    activeGeoJsonLayer.eachLayer(l => {
      l.setStyle(DIMMED_STYLE);
    });

    const targetLayers = cpLayerIndex[cp] || [];
    const isLocked = lockedCp === cp;
    const styleToUse = isLocked ? LOCKED_STYLE : HOVER_STYLE;

    targetLayers.forEach(layer => {
      layer.setStyle({
        ...styleToUse,
        fillColor: getCpColor(cp)
      });
      if (!L.Browser.ie && !L.Browser.opera && !L.Browser.edge) {
        layer.bringToFront();
      }
    });

    syncSidebarSelection(cp);

    // Actualizar insignia activa en el mapa
    document.querySelectorAll('.cp-map-badge.active').forEach(b => b.classList.remove('active'));
    const targetBadge = document.querySelector(`.cp-map-badge[data-cp="${cp}"]`);
    if (targetBadge) {
      targetBadge.classList.add('active');
    }
  }

  // Alumbrar tenuemente un código postal vecino / fronterizo
  function highlightNeighborTenue(neighborCp) {
    const layers = cpLayerIndex[neighborCp];
    if (!layers) return;

    layers.forEach(l => {
      l.setStyle(TENUE_BORDER_STYLE);
      l.bringToFront();
      activeTenueLayers.push(l);
    });
  }

  function resetAllStyles() {
    clearTenueHighlights();
    activeGeoJsonLayer.eachLayer(layer => {
      activeGeoJsonLayer.resetStyle(layer);
    });
    syncSidebarSelection(null);

    // Restaurar insignias en el mapa
    document.querySelectorAll('.cp-map-badge.active').forEach(b => b.classList.remove('active'));
    if (lockedCp) {
      const activeBadge = document.querySelector(`.cp-map-badge[data-cp="${lockedCp}"]`);
      if (activeBadge) activeBadge.classList.add('active');
    }
  }

  // =========================================================================
  // CÁLCULO DE COCINA MÁS CERCANA Y ÓPTIMA EN DISTANCIA
  // =========================================================================

  // Centros visuales optimizados para códigos postales de geometría asimétrica o muy alargada
  const CP_CUSTOM_CENTERS = {
    // 28108: El bounding box se extiende varios km al este hacia el río Jarama, desplazando el centroide al campo/golf.
    // Anclamos su centro en el verdadero núcleo comercial y residencial (Metro La Moraleja / Diversia / Arroyo de la Vega):
    '28108': [40.5283, -3.6417]
  };

  function getCpCenter(cp) {
    if (cp && CP_CUSTOM_CENTERS[String(cp).trim()]) {
      return CP_CUSTOM_CENTERS[String(cp).trim()];
    }
    const layers = cpLayerIndex[cp];
    if (layers && layers.length > 0) {
      const group = L.featureGroup(layers);
      const center = group.getBounds().getCenter();
      return [center.lat, center.lng];
    }
    return null;
  }

  function calculateKitchenRankings(fromLat, fromLon, cp = null) {
    const fromPoint = L.latLng(fromLat, fromLon);
    const assignedKitchenId = cp ? CP_TO_KITCHEN_ASSIGNMENT[String(cp).trim()] : null;

    const list = COCINAS.map(cocina => {
      const kPoint = L.latLng(cocina.lat, cocina.lon);
      const meters = fromPoint.distanceTo(kPoint);
      const km = meters / 1000;
      const isAssigned = assignedKitchenId ? (cocina.id === assignedKitchenId) : false;
      return {
        ...cocina,
        meters: Math.round(meters),
        kmText: km < 1 ? `${Math.round(meters)} m` : `${km.toFixed(1)} km`,
        rawKm: km,
        isAssigned: isAssigned
      };
    });

    if (assignedKitchenId) {
      list.sort((a, b) => {
        if (a.isAssigned) return -1;
        if (b.isAssigned) return 1;
        return a.meters - b.meters;
      });
    } else {
      list.sort((a, b) => a.meters - b.meters);
    }

    return list;
  }

  function clearOptimalRouteLine() {
    if (optimalRouteLine) {
      map.removeLayer(optimalRouteLine);
      optimalRouteLine = null;
    }
  }

  function updateOptimalKitchenDisplay(fromLat, fromLon, cp, drawLine = false) {
    const rankings = calculateKitchenRankings(fromLat, fromLon, cp);
    const optimal = rankings[0];

    if (hudKitchenCard) {
      hudKitchenCard.style.display = 'flex';
      if (hudKitchenName) hudKitchenName.textContent = optimal.name;
      if (hudKitchenDistBadge) {
        hudKitchenDistBadge.textContent = optimal.kmText;
        if (optimal.isAssigned) {
          hudKitchenDistBadge.style.background = 'rgba(16, 185, 129, 0.25)';
          hudKitchenDistBadge.style.color = '#34d399';
          hudKitchenDistBadge.style.borderColor = '#10b981';
        } else {
          hudKitchenDistBadge.style.background = 'rgba(245, 158, 11, 0.25)';
          hudKitchenDistBadge.style.color = '#fef08a';
          hudKitchenDistBadge.style.borderColor = 'rgba(245, 158, 11, 0.4)';
        }
      }
      if (hudKitchenAddress) hudKitchenAddress.textContent = `${optimal.address} • CP ${optimal.cp}`;

      const hudKitchenBadgeTitle = document.getElementById('hud-kitchen-badge-title');
      if (hudKitchenBadgeTitle) {
        if (optimal.isAssigned) {
          hudKitchenBadgeTitle.innerHTML = '⭐ Cocina Asignada';
          hudKitchenBadgeTitle.parentElement.style.background = 'rgba(16, 185, 129, 0.2)';
          hudKitchenBadgeTitle.parentElement.style.borderColor = 'rgba(16, 185, 129, 0.5)';
        } else {
          hudKitchenBadgeTitle.innerHTML = 'Cocina Más Cercana';
          hudKitchenBadgeTitle.parentElement.style.background = 'rgba(245, 158, 11, 0.2)';
          hudKitchenBadgeTitle.parentElement.style.borderColor = 'rgba(245, 158, 11, 0.4)';
        }
      }

      if (hudKitchenGotoBtn) {
        hudKitchenGotoBtn.onclick = (e) => {
          e.stopPropagation();
          selectCocina(optimal.id);
        };
      }
    }

    // Dibujar o actualizar línea de ruta directa en el mapa
    if (drawLine) {
      clearOptimalRouteLine();
      const routeColor = optimal.isAssigned ? '#10b981' : '#f59e0b';
      optimalRouteLine = L.polyline([[fromLat, fromLon], [optimal.lat, optimal.lon]], {
        color: routeColor,
        weight: 3.5,
        dashArray: '8, 8',
        opacity: 0.9,
        lineCap: 'round',
        className: 'optimal-route-polyline'
      }).addTo(map);

      optimalRouteLine.bindTooltip(
        optimal.isAssigned
          ? `⭐ <b>${optimal.name}</b>: Cocina Asignada Operativamente a <b>${optimal.kmText}</b>`
          : `🍳 Cocina más cercana y óptima: <b>${optimal.name}</b> a <b>${optimal.kmText}</b>`,
        { sticky: true }
      );
    }

    // Actualizar el ranking de las 3 cocinas en la pestaña del Drawer
    renderKitchensRankingDrawer(rankings, cp);

    return optimal;
  }

  function highlightKitchenCoverage(kitchenId) {
    const cocina = COCINAS.find(c => c.id === kitchenId);
    if (!cocina) return;
    const cpList = KITCHEN_ASSIGNED_ZONES[kitchenId];
    if (!cpList || cpList.length === 0) {
      showToast(`ℹ️ ${cocina.name} no tiene zonas específicas asignadas.`);
      return;
    }

    if (currentScope !== 'area' && currentScope !== kitchenId) {
      setScope('area');
    }

    clearTenueHighlights();
    clearOptimalRouteLine();

    // Atenuar todas las capas
    if (activeGeoJsonLayer) {
      activeGeoJsonLayer.eachLayer(l => l.setStyle(DIMMED_STYLE));
    }

    const matchedLayers = [];
    const isFuencarral = (kitchenId === 'fuencarral');
    const isAlcorcon = (kitchenId === 'alcorcon');
    const fillCol = isFuencarral ? '#f59e0b' : (isAlcorcon ? '#10b981' : '#3b82f6');

    cpList.forEach(cp => {
      const layers = cpLayerIndex[cp];
      if (layers && layers.length > 0) {
        layers.forEach(l => {
          l.setStyle({
            weight: 3.5,
            color: '#ffffff',
            dashArray: '',
            fillOpacity: 0.85,
            fillColor: fillCol,
            opacity: 1
          });
          matchedLayers.push(l);
        });
      }
    });

    if (matchedLayers.length > 0) {
      const group = L.featureGroup(matchedLayers);
      map.flyToBounds(group.getBounds(), { padding: [35, 35], duration: 1.0 });
      showToast(`🍳 Mostrando ${cpList.length} zonas asignadas a ${cocina.name}`);
    }

    // Si el drawer de cocinas está cerrado, abrirlo
    if (streetsDrawer && streetsDrawer.classList.contains('collapsed')) {
      streetsDrawer.classList.remove('collapsed');
      if (toggleStreetsNavBtn) toggleStreetsNavBtn.classList.add('active');
    }
    if (tabCocinasBtn) {
      tabCocinasBtn.click();
    }
  }

  function renderKitchensRankingDrawer(rankings, currentCp) {
    if (!kitchensRankingList) return;
    kitchensRankingList.innerHTML = '';

    const assignedKid = currentCp ? CP_TO_KITCHEN_ASSIGNMENT[String(currentCp).trim()] : null;

    rankings.forEach((k, idx) => {
      const isOptimal = idx === 0;
      const isAssigned = k.isAssigned || (assignedKid && k.id === assignedKid);
      const card = document.createElement('div');
      card.className = `kitchen-ranking-card ${isAssigned ? 'assigned' : (isOptimal ? 'optimal' : '')}`;

      const medal = idx === 0 ? '🥇' : (idx === 1 ? '🥈' : '🥉');
      const badgeHtml = isAssigned
        ? '<span style="font-size:10px; background:#10b981; color:#0f172a; padding:2px 7px; border-radius:10px; font-weight:800; display:inline-flex; align-items:center; gap:3px;">⭐ ASIGNADA OPERATIVAMENTE</span>'
        : (isOptimal ? '<span style="font-size:10px; background:#f59e0b; color:#0f172a; padding:1px 6px; border-radius:10px; font-weight:800;">MÁS CERCANA</span>' : '');

      card.innerHTML = `
        <div class="kitchen-ranking-top">
          <div class="kitchen-rank-tag ${isAssigned ? 'assigned-tag' : (isOptimal ? 'gold' : '')}">
            <span>${medal}</span>
            <span>${k.name}</span>
            ${badgeHtml}
          </div>
          <span class="kitchen-rank-dist" style="${isAssigned ? 'color:#34d399; background:rgba(16,185,129,0.2); border-color:#10b981;' : ''}">${k.kmText}</span>
        </div>
        <div class="kitchen-ranking-meta">
          📍 ${k.address} • CP ${k.cp} (${k.zona})
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center; margin-top:2px;">
          <span style="font-size:10px; color:${isAssigned ? '#34d399' : '#94a3b8'};">
            ${isAssigned ? '✅ Código postal asignado a su ruta' : `${(KITCHEN_ASSIGNED_ZONES[k.id] || []).length} CPs en zona`}
          </span>
          <button class="kitchen-ranking-btn">
            Navegar a esta cocina ➔
          </button>
        </div>
      `;

      card.addEventListener('click', () => {
        selectCocina(k.id);
      });

      kitchensRankingList.appendChild(card);
    });

    // Añadir Bloque Directorio de Coberturas Operativas
    const zonesBlock = document.createElement('div');
    zonesBlock.className = 'kitchen-coverage-zones-block';
    zonesBlock.innerHTML = `
      <div style="margin-top:14px; padding-top:12px; border-top:1px solid rgba(255, 255, 255, 0.1);">
        <div style="font-size:12px; font-weight:800; color:#f8fafc; margin-bottom:4px; display:flex; align-items:center; gap:6px;">
          <span>🗺️</span> Zonas Operativas Asignadas
        </div>
        <div style="font-size:11px; color:#94a3b8; margin-bottom:10px;">
          Haz clic en cualquier código para enfocarlo o en el botón para iluminar toda la cobertura de la cocina:
        </div>

        <!-- Cocina Norte (38 CPs) -->
        <div class="kitchen-zone-accordion" style="background:rgba(59, 130, 246, 0.08); border:1px solid rgba(59, 130, 246, 0.3); border-radius:8px; padding:10px; margin-bottom:8px;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
            <div style="font-size:11px; font-weight:800; color:#60a5fa; display:flex; align-items:center; gap:5px;">
              <span>🍳</span> Cocina Norte
              <span style="background:#3b82f6; color:#ffffff; font-size:10px; padding:1px 6px; border-radius:10px; font-weight:800;">38 CPs</span>
            </div>
            <button class="btn-highlight-coverage" data-kitchen="norte" style="background:rgba(59,130,246,0.2); border:1px solid #3b82f6; color:#93c5fd; font-size:10px; font-weight:700; border-radius:5px; padding:3px 8px; cursor:pointer;">
              🗺️ Iluminar en mapa
            </button>
          </div>
          <div class="kitchen-chips-list" style="display:flex; flex-wrap:wrap; gap:4px;">
            ${(KITCHEN_ASSIGNED_ZONES.norte || []).map(cp => {
              const short = formatShortCp(cp);
              const isActive = (currentCp === cp);
              return `<button class="cp-chip-btn ${isActive ? 'active' : ''}" data-cp="${cp}" title="CP ${cp}">#${short}</button>`;
            }).join('')}
          </div>
        </div>

        <!-- Cocina Fuencarral (16 CPs) -->
        <div class="kitchen-zone-accordion" style="background:rgba(245, 158, 11, 0.08); border:1px solid rgba(245, 158, 11, 0.3); border-radius:8px; padding:10px; margin-bottom:8px;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
            <div style="font-size:11px; font-weight:800; color:#fbbf24; display:flex; align-items:center; gap:5px;">
              <span>🍳</span> Cocina Fuencarral
              <span style="background:#f59e0b; color:#0f172a; font-size:10px; padding:1px 6px; border-radius:10px; font-weight:800;">16 CPs</span>
            </div>
            <button class="btn-highlight-coverage" data-kitchen="fuencarral" style="background:rgba(245,158,11,0.2); border:1px solid #f59e0b; color:#fef08a; font-size:10px; font-weight:700; border-radius:5px; padding:3px 8px; cursor:pointer;">
              🗺️ Iluminar en mapa
            </button>
          </div>
          <div class="kitchen-chips-list" style="display:flex; flex-wrap:wrap; gap:4px;">
            ${KITCHEN_ASSIGNED_ZONES.fuencarral.map(cp => {
              const short = formatShortCp(cp);
              const isActive = (currentCp === cp);
              return `<button class="cp-chip-btn ${isActive ? 'active' : ''}" data-cp="${cp}" title="CP ${cp}">#${short}</button>`;
            }).join('')}
          </div>
        </div>

        <!-- Cocina Alcorcón (35 CPs) -->
        <div class="kitchen-zone-accordion" style="background:rgba(16, 185, 129, 0.08); border:1px solid rgba(16, 185, 129, 0.3); border-radius:8px; padding:10px;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
            <div style="font-size:11px; font-weight:800; color:#34d399; display:flex; align-items:center; gap:5px;">
              <span>🍳</span> Cocina Alcorcón
              <span style="background:#10b981; color:#0f172a; font-size:10px; padding:1px 6px; border-radius:10px; font-weight:800;">35 CPs</span>
            </div>
            <button class="btn-highlight-coverage" data-kitchen="alcorcon" style="background:rgba(16,185,129,0.2); border:1px solid #10b981; color:#a7f3d0; font-size:10px; font-weight:700; border-radius:5px; padding:3px 8px; cursor:pointer;">
              🗺️ Iluminar en mapa
            </button>
          </div>
          <div class="kitchen-chips-list" style="display:flex; flex-wrap:wrap; gap:4px;">
            ${KITCHEN_ASSIGNED_ZONES.alcorcon.map(cp => {
              const short = formatShortCp(cp);
              const isActive = (currentCp === cp);
              return `<button class="cp-chip-btn ${isActive ? 'active' : ''}" data-cp="${cp}" title="CP ${cp}">#${short}</button>`;
            }).join('')}
          </div>
        </div>
      </div>
    `;

    zonesBlock.querySelectorAll('.cp-chip-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const cp = btn.dataset.cp;
        selectAndFocusCp(cp, true);
      });
    });

    zonesBlock.querySelectorAll('.btn-highlight-coverage').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const kid = btn.dataset.kitchen;
        highlightKitchenCoverage(kid);
      });
    });

    kitchensRankingList.appendChild(zonesBlock);
  }

  // --- Actualizar HUD Gigante ---
  function updateGiantHud(data, isLocked) {
    giantHud.classList.remove('idle');
    const shortCp = formatShortCp(data.cp);
    giantCpNumber.innerHTML = `${data.cp} <span class="hud-short-badge" title="Código postal abreviado (xx / xxx)">#${shortCp}</span>`;
    hudZoneName.textContent = data.zona;
    hudMunicipality.textContent = data.municipio;
    hudZoneType.textContent = data.es_capital ? 'Madrid Capital' : 'Comunidad de Madrid';

    hudStatusDot.style.background = isLocked ? '#facc15' : '#38bdf8';
    hudStatusDot.style.boxShadow = isLocked ? '0 0 10px #facc15' : '0 0 10px #38bdf8';

    // Calcular cocina más cercana y óptima y repartidor más cercano
    let optimal = null;
    const center = getCpCenter(data.cp);
    if (center) {
      optimal = updateOptimalKitchenDisplay(center[0], center[1], data.cp, isLocked);
      updateOptimalDriverDisplay(center[0], center[1], data.cp);
    }

    // Actualizar píldora minimizada si la tarjeta está cerrada
    if (reopenHudText) {
      const shortName = data.zona.split('(')[0].trim() || data.municipio;
      const optText = optimal ? ` • 🍳 <b>${optimal.name}</b> (${optimal.kmText})` : '';
      reopenHudText.innerHTML = `CP: <b class="pill-cp">${data.cp}</b> <span class="pill-short-cp">(#${shortCp})</span> (${shortName})${optText}`;
    }

    // Actualizar botón para consultar direcciones a demanda
    const numStreets = (window.MADRID_STREETS && window.MADRID_STREETS[data.cp]) ? window.MADRID_STREETS[data.cp].length : 0;
    if (hudShowStreetsBadge) {
      hudShowStreetsBadge.textContent = numStreets > 0 ? `${numStreets} calles ▾` : 'Ver calles ▾';
    }
  }

  function resetHud() {
    giantHud.classList.add('idle');
    giantCpNumber.textContent = '-----';
    hudZoneName.textContent = 'Pasa el cursor sobre cualquier zona para ver su código postal y distrito';
    hudMunicipality.textContent = 'Comunidad de Madrid';
    hudZoneType.textContent = currentScope === 'capital' ? '55 CPs Capital' : '298 CPs Comunidad';
    hudStatusDot.style.background = '#64748b';
    hudStatusDot.style.boxShadow = 'none';
    if (hudKitchenCard) hudKitchenCard.style.display = 'none';
    if (hudDriverCard) hudDriverCard.style.display = 'none';
    clearOptimalRouteLine();
    clearTenueHighlights();
  }

  // --- Seleccionar y Enfocar un CP ---
  function selectAndFocusCp(cp, zoomIn = true) {
    if (!cpLayerIndex[cp]) {
      if (allFeatures.some(f => f.properties.cp === cp)) {
        setScope('comunidad');
      } else {
        showToast(`Código postal ${cp} no encontrado en Madrid.`);
        return;
      }
    }

    lockedCp = cp;
    highlightCp(cp);
    openHud();
    updateGiantHud(cpDataIndex[cp], true);

    const center = getCpCenter(cp);
    if (center) {
      const optimal = updateOptimalKitchenDisplay(center[0], center[1], cp, true);
      showToast(`📍 CP ${cp} — Cocina más cercana: 🍳 ${optimal.name} a ${optimal.kmText}`);
    }

    if (zoomIn) {
      const layers = cpLayerIndex[cp];
      if (layers && layers.length > 0) {
        const group = L.featureGroup(layers);
        map.fitBounds(group.getBounds(), {
          padding: [80, 80],
          maxZoom: 15,
          duration: 0.8
        });
      }
    }

    if (statsHovered) statsHovered.innerHTML = `Seleccionado: <b>CP ${cp}</b>`;
    // Actualizar datos de calles solo si el panel ya estaba abierto voluntariamente
    if (!streetsDrawer.classList.contains('collapsed')) {
      updateStreetsDrawerData(cp);
    }
  }

  // =========================================================================
  // DETECCIÓN DE PUNTOS GEOGRÁFICOS, POLÍGONOS Y DISTANCIAS A LA FRONTERA
  // =========================================================================

  // Algoritmo Ray-Casting para saber si un punto está dentro de un anillo
  function isPointInsidePolygon(lat, lon, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1]; // lon, lat
      const xj = ring[j][0], yj = ring[j][1];
      const intersect = ((yi > lat) !== (yj > lat)) &&
                        (lon < (xj - xi) * (lat - yi) / (yj - yi) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function findCpContainingPoint(lat, lon) {
    let list;
    if (currentScope === 'capital') list = capitalFeatures;
    else if (currentScope === 'norte') list = norteFeatures;
    else if (currentScope === 'fuencarral') list = fuencarralFeatures;
    else if (currentScope === 'alcorcon') list = alcorconFeatures;
    else list = allFeatures;
    for (const feat of list) {
      const geom = feat.geometry;
      if (geom.type === 'Polygon') {
        if (isPointInsidePolygon(lat, lon, geom.coordinates[0])) {
          return feat.properties.cp;
        }
      } else if (geom.type === 'MultiPolygon') {
        for (const poly of geom.coordinates) {
          if (isPointInsidePolygon(lat, lon, poly[0])) {
            return feat.properties.cp;
          }
        }
      }
    }
    return null;
  }

  // Distancia perpendicular de un punto a un segmento (en metros)
  function distanceToSegmentMeters(lat, lon, lat1, lon1, lat2, lon2) {
    const latMid = ((lat1 + lat2) / 2) * (Math.PI / 180);
    const mPerDegLat = 111132.95;
    const mPerDegLon = 111412.84 * Math.cos(latMid);

    const x = lon * mPerDegLon;
    const y = lat * mPerDegLat;
    const x1 = lon1 * mPerDegLon;
    const y1 = lat1 * mPerDegLat;
    const x2 = lon2 * mPerDegLon;
    const y2 = lat2 * mPerDegLat;

    const dx = x2 - x1;
    const dy = y2 - y1;
    const l2 = dx * dx + dy * dy;
    if (l2 === 0) return Math.sqrt((x - x1) * (x - x1) + (y - y1) * (y - y1));

    let t = ((x - x1) * dx + (y - y1) * dy) / l2;
    t = Math.max(0, Math.min(1, t));
    const px = x1 + t * dx;
    const py = y1 + t * dy;

    return Math.sqrt((x - px) * (x - px) + (y - py) * (y - py));
  }

  // Encuentra la frontera más cercana a un punto y el CP vecino
  function checkBoundaryProximity(lat, lon, primaryCp) {
    const neighbors = cpNeighbors[primaryCp] || [];
    let minDistance = 999999;
    let closestNeighbor = null;

    // Obtener anillos de los vecinos para medir distancia al límite compartido
    neighbors.forEach(nCp => {
      const layers = cpLayerIndex[nCp] || [];
      layers.forEach(layer => {
        const latlngs = layer.getLatLngs();
        function checkRings(rings) {
          if (!Array.isArray(rings) || rings.length === 0) return;
          if (rings[0] instanceof L.LatLng) {
            for (let i = 0; i < rings.length - 1; i++) {
              const d = distanceToSegmentMeters(lat, lon, rings[i].lat, rings[i].lng, rings[i + 1].lat, rings[i + 1].lng);
              if (d < minDistance) {
                minDistance = d;
                closestNeighbor = nCp;
              }
            }
          } else {
            rings.forEach(checkRings);
          }
        }
        checkRings(latlngs);
      });
    });

    return {
      distanceMeters: Math.round(minDistance),
      isFrontier: minDistance <= 250, // Si está a menos de 250 metros de la frontera
      closestNeighbor: closestNeighbor
    };
  }

  // =========================================================================
  // MARCADOR DE DIRECCIÓN Y NAVEGACIÓN
  // =========================================================================

  function placeAddressMarker(lat, lon, addressName, cp, frontierInfo, optimal) {
    if (activeAddressMarker) {
      map.removeLayer(activeAddressMarker);
    }

    const customIcon = L.divIcon({
      className: 'custom-address-marker',
      html: `
        <div class="marker-pin-body">
          <span class="marker-pin-inner">📍</span>
        </div>
        <div class="marker-pin-pulse"></div>
      `,
      iconSize: [36, 48],
      iconAnchor: [18, 48],
      popupAnchor: [0, -48]
    });

    activeAddressMarker = L.marker([lat, lon], { icon: customIcon }).addTo(map);

    let popupHtml = `
      <div class="address-popup-content">
        <div class="address-popup-title">
          <span>📍</span> <b>${addressName}</b>
        </div>
        <div>Código Postal asignado: <span class="address-popup-cp">${cp}</span></div>
        ${optimal ? `<div style="margin-top:4px; font-size:12px; color:#facc15;">🍳 <b>Cocina óptima:</b> ${optimal.name} (${optimal.kmText})</div>` : ''}
    `;

    if (frontierInfo && frontierInfo.isFrontier && frontierInfo.closestNeighbor) {
      const nData = cpDataIndex[frontierInfo.closestNeighbor];
      const nName = nData ? nData.zona.split('(')[0].trim() : 'Zona vecina';
      popupHtml += `
        <div class="address-popup-frontier">
          ⚠️ <b>Zona Fronteriza:</b> A ${frontierInfo.distanceMeters} m del límite con el <b>CP ${frontierInfo.closestNeighbor}</b> (${nName}).
        </div>
      `;
    }

    popupHtml += `</div>`;
    activeAddressMarker.bindPopup(popupHtml).openPopup();
  }

  // =========================================================================
  // GESTIÓN DE INSIGNIAS NUMÉRICAS DE CÓDIGOS POSTALES (xx / xxx)
  // =========================================================================

  function updateCpLabelsButtonUI() {
    if (!toggleCpLabelsBtn) return;
    if (showCpLabels) {
      toggleCpLabelsBtn.classList.add('active');
      if (cpLabelsStatus) cpLabelsStatus.textContent = 'ON';
    } else {
      toggleCpLabelsBtn.classList.remove('active');
      if (cpLabelsStatus) cpLabelsStatus.textContent = 'OFF';
    }
  }

  function toggleCpLabels() {
    showCpLabels = !showCpLabels;
    localStorage.setItem('madrid_show_cp_labels', showCpLabels);
    renderCpLabels();
    showToast(showCpLabels ? '🔢 Números de CP activados en el mapa' : 'Números de CP ocultados');
  }

  function renderCpLabels() {
    if (!cpLabelsLayerGroup) return;
    cpLabelsLayerGroup.clearLayers();
    cpLabelMarkers = {};
    updateCpLabelsButtonUI();

    if (!showCpLabels) return;

    const cps = Object.keys(cpDataIndex);
    cps.forEach(cp => {
      const center = getCpCenter(cp);
      if (!center) return;

      const shortCp = formatShortCp(cp);
      const data = cpDataIndex[cp] || {};
      const isSelected = (lockedCp === cp);
      const assignedKid = (typeof CP_TO_KITCHEN_ASSIGNMENT !== 'undefined') ? CP_TO_KITCHEN_ASSIGNMENT[String(cp).trim()] : null;
      const kitchenBadgeClass = assignedKid ? `kitchen-${assignedKid}` : 'kitchen-norte';
      const kitchenTag = assignedKid === 'fuencarral' ? '🍳 Fuencarral' : (assignedKid === 'alcorcon' ? '🍳 Alcorcón' : '🍳 Cocina Norte / Centro');
      const labelTitle = `CP ${cp} (#${shortCp}) — ${data.zona ? data.zona.split('(')[0].trim() : (data.municipio || '')} • ${kitchenTag}`;

      const badgeHtml = `<div class="cp-map-badge ${kitchenBadgeClass} ${isSelected ? 'active' : ''}" data-cp="${cp}" title="${labelTitle}">${shortCp}</div>`;

      const icon = L.divIcon({
        className: 'cp-map-label-wrapper',
        html: badgeHtml,
        iconSize: [0, 0],
        iconAnchor: [0, 0]
      });

      const marker = L.marker(center, {
        icon: icon,
        interactive: true,
        keyboard: false,
        zIndexOffset: isSelected ? 800 : 350
      });

      marker.on('click', (e) => {
        L.DomEvent.stopPropagation(e);
        selectAndFocusCp(cp, true);
      });

      marker.on('mouseover', () => {
        if (hoveredCp !== cp) {
          highlightCp(cp);
          updateGiantHud(data, false);
        }
      });

      marker.on('mouseout', () => {
        if (!lockedCp) {
          resetAllStyles();
          resetHud();
        } else {
          highlightCp(lockedCp);
          updateGiantHud(cpDataIndex[lockedCp], true);
        }
      });

      cpLabelMarkers[cp] = marker;
      cpLabelsLayerGroup.addLayer(marker);
    });
  }

  // =========================================================================
  // GESTIÓN DE MARCADORES Y NAVEGACIÓN DE NUESTRAS 3 COCINAS
  // =========================================================================

  function renderKitchenMarkers() {
    cocinasLayerGroup.clearLayers();

    COCINAS.forEach(cocina => {
      const customIcon = L.divIcon({
        className: 'kitchen-custom-marker',
        html: `
          <div class="kitchen-marker-container">
            <div class="kitchen-marker-pulse"></div>
            <div class="kitchen-marker-pin" title="${cocina.name} • CP ${cocina.cp}">
              <span class="kitchen-marker-icon">🍳</span>
            </div>
            <div class="kitchen-marker-label">${cocina.name}</div>
          </div>
        `,
        iconSize: [40, 52],
        iconAnchor: [20, 36],
        popupAnchor: [0, -36]
      });

      const marker = L.marker([cocina.lat, cocina.lon], {
        icon: customIcon,
        zIndexOffset: 1200
      });

      const popupHtml = `
        <div class="address-popup-content">
          <div class="address-popup-title" style="color: #f59e0b; display:flex; align-items:center; gap:6px;">
            <span style="font-size:16px;">🍳</span> <b>${cocina.name}</b>
          </div>
          <div style="font-size:12px; color:#f1f5f9; margin: 4px 0;">
            📍 <b>Dirección:</b> ${cocina.address}
          </div>
          <div style="font-size:12px; color:#94a3b8; margin-bottom: 6px;">
            📮 <b>Código Postal:</b> <span class="address-popup-cp">${cocina.cp}</span> (${cocina.zona})
          </div>
          <div style="display:inline-flex; align-items:center; gap:5px; padding:3px 8px; border-radius:6px; background:rgba(245, 158, 11, 0.2); border:1px solid rgba(245,158,11,0.5); font-size:11px; color:#fef08a; font-weight:700;">
            <span>🔥</span> Ubicación Fija Operativa
          </div>
        </div>
      `;
      marker.bindPopup(popupHtml);

      marker.on('click', (e) => {
        L.DomEvent.stopPropagation(e);
        selectCocina(cocina.id);
      });

      marker.addTo(cocinasLayerGroup);
      kitchenMarkers[cocina.id] = marker;
    });
  }

  function selectCocina(cocinaId) {
    const cocina = COCINAS.find(c => c.id === cocinaId);
    if (!cocina) return;

    // Si la cocina es de Alcorcón y estamos en alcance capital, cambiar a comunidad
    if (cocina.scope === 'comunidad' && currentScope === 'capital') {
      setScope('comunidad');
    }

    // Limpiar marcador de dirección previa si lo hubiere
    if (activeAddressMarker) {
      map.removeLayer(activeAddressMarker);
      activeAddressMarker = null;
    }

    // Centrar mapa en la cocina con animación
    map.flyTo([cocina.lat, cocina.lon], 16, { duration: 0.9 });

    // Seleccionar y resaltar el código postal correspondiente
    selectAndFocusCp(cocina.cp, false);

    // Comprobar cercanía a la frontera de otro CP
    const frontierInfo = checkBoundaryProximity(cocina.lat, cocina.lon, cocina.cp);
    if (frontierInfo.isFrontier && frontierInfo.closestNeighbor) {
      const neighborCp = frontierInfo.closestNeighbor;
      const nData = cpDataIndex[neighborCp];
      const nZoneName = nData ? nData.zona.split('(')[0].trim() : 'Zona limítrofe';

      highlightNeighborTenue(neighborCp);

      hudFrontierBanner.classList.add('visible');
      hudFrontierText.innerHTML = `⚠️ <b>Zona Fronteriza:</b> ${cocina.name} está a <b>${frontierInfo.distanceMeters} m</b> del límite con <b>CP ${neighborCp}</b> (${nZoneName}). <i>Zona limítrofe alumbrada en tenue.</i>`;

      showToast(`🍳 ${cocina.name} (CP ${cocina.cp}) — ¡A ${frontierInfo.distanceMeters}m de la frontera con CP ${neighborCp}!`);
    } else {
      hudFrontierBanner.classList.remove('visible');
      showToast(`🍳 ${cocina.name} seleccionada en CP ${cocina.cp} (${cocina.address})`);
    }

    // Abrir el popup del marcador
    const marker = kitchenMarkers[cocina.id];
    if (marker) {
      setTimeout(() => {
        marker.openPopup();
      }, 350);
    }

    // Actualizar input de búsqueda con el nombre de la cocina
    searchInput.value = `${cocina.name} (${cocina.address})`;
    clearSearchBtn.classList.add('visible');

    // Actualizar panel de calles solo si el usuario ya lo tenía abierto
    if (!streetsDrawer.classList.contains('collapsed')) {
      updateStreetsDrawerData(cocina.cp);
    }
  }

  // =========================================================================
  // GESTIÓN DE FLOTA Y REPARTIDORES (CONTROL Y ASIGNACIÓN)
  // =========================================================================

  const STORAGE_KEY_DRIVERS = 'madrid_delivery_drivers_traccar_v3';
  const ALLOWED_GPS_SOURCES = new Set(['traccar_client', 'traccar', 'web_portal', 'apk_custom']);

  // Flota inicial 100% vacía: solo aparecerán repartidores cuando emitan señales en vivo
  const DEFAULT_DRIVERS = [];

  let drivers = loadDrivers();

  function loadDrivers() {
    try {
      // Limpiar versiones anteriores y ubicaciones simuladas o de pruebas
      localStorage.removeItem('madrid_delivery_drivers_v1');
      localStorage.removeItem('madrid_delivery_drivers_v2');
      localStorage.removeItem('madrid_sync_event');

      const stored = localStorage.getItem(STORAGE_KEY_DRIVERS);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed)) {
          return parsed.filter(d => !d.source || ALLOWED_GPS_SOURCES.has(d.source));
        }
      }
    } catch (e) {
      console.warn('Error loading drivers:', e);
    }
    return [];
  }

  function normalizeDriverKey(raw) {
    return (raw || '')
      .toString()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
  }

  function formatDriverDisplayName(rawId, explicitName) {
    if (explicitName && explicitName.toString().trim()) {
      return explicitName.toString().trim();
    }
    return (rawId || '')
      .toString()
      .trim()
      .replace(/[_-]+/g, ' ')
      .split(/\s+/)
      .filter(Boolean)
      .map(w => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ') || 'Repartidor';
  }

  function findMatchingDriver(driverId, driverName) {
    const idKey = normalizeDriverKey(driverId);
    const nameKey = normalizeDriverKey(driverName);
    if (!idKey && !nameKey) return null;

    return drivers.find(d => {
      const dIdKey = normalizeDriverKey(d.id);
      const dNameKey = normalizeDriverKey(d.name);
      return (idKey && (dIdKey === idKey || dNameKey === idKey)) ||
             (nameKey && (dNameKey === nameKey || dIdKey === nameKey));
    }) || null;
  }

  function getDriverSignalInfo(driver) {
    const lastTime = driver.lastGpsTime || driver.lastUpdate;
    if (driver.isGpsActive === false) {
      const ageLabel = lastTime ? ` (hace ${Math.max(0, Math.round((Date.now() - lastTime) / 1000))}s)` : '';
      return { label: `🛑 Turno pausado${ageLabel}`, color: '#94a3b8', ageSec: null, isStale: true };
    }
    if (!lastTime) {
      return { label: '⚪ Esperando señal GPS', color: '#94a3b8', ageSec: null, isStale: false };
    }
    const ageSec = Math.max(0, Math.round((Date.now() - lastTime) / 1000));
    if (ageSec <= 25) {
      return { label: `🟢 En vivo (hace ${ageSec}s)`, color: '#4ade80', ageSec, isStale: false };
    }
    if (ageSec <= 60) {
      return { label: `🟡 Señal lenta (hace ${ageSec}s)`, color: '#facc15', ageSec, isStale: false };
    }
    const mins = Math.floor(ageSec / 60);
    return { label: `🔴 Sin señal (hace ${mins}m ${ageSec % 60}s)`, color: '#f87171', ageSec, isStale: true };
  }

  function clearAllFleetLocations(notify = true) {
    // 1. Quitar todos los marcadores del mapa
    Object.keys(driverMarkers).forEach(id => {
      if (driverMarkers[id]) {
        map.removeLayer(driverMarkers[id]);
      }
    });
    for (const k in driverMarkers) delete driverMarkers[k];

    // 2. Quitar todas las estelas de ruta del mapa
    Object.keys(driverTrails).forEach(id => {
      if (driverTrails[id]) {
        map.removeLayer(driverTrails[id]);
      }
    });
    for (const k in driverTrails) delete driverTrails[k];

    // 3. Vaciar lista de repartidores en memoria y almacenamiento local
    drivers = [];
    try {
      localStorage.removeItem(STORAGE_KEY_DRIVERS);
      localStorage.removeItem('madrid_delivery_drivers_v2');
      localStorage.removeItem('madrid_delivery_drivers_v1');
      localStorage.removeItem('madrid_sync_event');
      localStorage.removeItem('madrid_logged_driver_id');
    } catch (e) {}

    renderDriversDrawer(currentDriverFilter);
    updateDriverBadges();

    if (notify) {
      showToast('🧹 Mapa limpiado. Esperando señales en vivo de Traccar...');
    }
  }

  function saveDrivers() {
    try {
      localStorage.setItem(STORAGE_KEY_DRIVERS, JSON.stringify(drivers));
    } catch (e) {
      console.warn('Error saving drivers:', e);
    }
    updateDriverBadges();
  }

  function getStatusLabel(status) {
    switch (status) {
      case 'disponible': return '🟢 Libre';
      case 'en_reparto': return '🟡 En ruta';
      case 'en_cocina': return '🔵 En cocina';
      case 'inactivo': return '⚪ Inactivo';
      default: return status;
    }
  }

  function getVehicleIcon(vehicle) {
    if (!vehicle) return '🛵';
    if (vehicle.includes('Bici')) return '🚴';
    if (vehicle.includes('Coche')) return '🚗';
    if (vehicle.includes('Patinete')) return '🛴';
    return '🛵';
  }

  function updateDriverBadges() {
    const total = drivers.length;
    const disponibles = drivers.filter(d => d.status === 'disponible').length;
    const enReparto = drivers.filter(d => d.status === 'en_reparto').length;
    const enCocina = drivers.filter(d => d.status === 'en_cocina').length;

    if (navDriversCount) navDriversCount.textContent = total;
    if (driversCountBadge) driversCountBadge.textContent = total;
    if (countFilterAll) countFilterAll.textContent = total;
    if (countFilterDisponible) countFilterDisponible.textContent = disponibles;
    if (countFilterReparto) countFilterReparto.textContent = enReparto;
    if (countFilterCocina) countFilterCocina.textContent = enCocina;
  }

  // =========================================================================
  // DIRECCIÓN ACTUAL DEL REPARTIDOR (geocodificación inversa con Nominatim)
  // Nominatim permite ~1 petición/segundo: usamos cola + caché y solo
  // volvemos a consultar si el repartidor se ha movido más de 40 m.
  // =========================================================================
  const driverAddressCache = {}; // driverId -> { lat, lon, address, ts }
  const reverseGeocodeQueue = [];
  const reverseGeocodePending = new Set();
  let reverseGeocodeBusy = false;
  const ADDRESS_REFRESH_METERS = 40;

  function formatReverseAddress(data) {
    const a = (data && data.address) || {};
    const street = a.road || a.pedestrian || a.footway || a.square || a.cycleway || a.path || '';
    const number = a.house_number ? ` ${a.house_number}` : '';
    const area = a.quarter || a.neighbourhood || a.suburb || a.city_district || '';
    const cp = a.postcode ? `${a.postcode} ` : '';
    const city = a.city || a.town || a.village || '';
    const line1 = street ? `${street}${number}` : (data && data.display_name ? data.display_name.split(',').slice(0, 2).join(',') : '');
    const line2 = [area, `${cp}${city}`.trim()].filter(Boolean).join(', ');
    return [line1, line2].filter(Boolean).join(' • ') || 'Dirección no disponible';
  }

  function getDriverAddressText(driver) {
    const cached = driverAddressCache[driver.id];
    if (!cached) return '🔎 Buscando dirección...';
    return cached.address;
  }

  function refreshDriverAddressInDom(driverId) {
    const driver = drivers.find(d => d.id === driverId);
    if (!driver) return;
    const text = getDriverAddressText(driver);
    document.querySelectorAll(`[data-driver-address="${driverId}"]`).forEach(el => {
      el.textContent = text;
    });
  }

  function requestDriverAddress(driver) {
    if (!driver || typeof driver.lat !== 'number' || typeof driver.lon !== 'number') return;
    const cached = driverAddressCache[driver.id];
    if (cached) {
      const moved = L.latLng(cached.lat, cached.lon).distanceTo(L.latLng(driver.lat, driver.lon));
      if (moved < ADDRESS_REFRESH_METERS) return;
    }
    if (reverseGeocodePending.has(driver.id)) return;
    reverseGeocodePending.add(driver.id);
    reverseGeocodeQueue.push(driver.id);
    processReverseGeocodeQueue();
  }

  async function processReverseGeocodeQueue() {
    if (reverseGeocodeBusy || reverseGeocodeQueue.length === 0) return;
    reverseGeocodeBusy = true;
    const driverId = reverseGeocodeQueue.shift();
    const driver = drivers.find(d => d.id === driverId);
    try {
      if (driver) {
        const lat = driver.lat;
        const lon = driver.lon;
        const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lon}&zoom=18&addressdetails=1&accept-language=es`;
        const res = await fetch(url, { headers: { 'Accept': 'application/json' } });
        if (res.ok) {
          const data = await res.json();
          driverAddressCache[driverId] = { lat, lon, address: formatReverseAddress(data), ts: Date.now() };
        } else if (!driverAddressCache[driverId]) {
          driverAddressCache[driverId] = { lat, lon, address: 'Dirección no disponible', ts: Date.now() };
        }
        refreshDriverAddressInDom(driverId);
      }
    } catch (e) {
      console.warn('Reverse geocoding error:', e);
    } finally {
      reverseGeocodePending.delete(driverId);
      setTimeout(() => {
        reverseGeocodeBusy = false;
        processReverseGeocodeQueue();
      }, 1100);
    }
  }

  function renderDriverMarkers() {
    driversLayerGroup.clearLayers();
    Object.keys(driverMarkers).forEach(k => delete driverMarkers[k]);

    drivers.forEach(driver => {
      const vehicleEmoji = getVehicleIcon(driver.vehicle);
      const firstName = driver.name.split(' ')[0];

      const markerHtml = `
        <div class="driver-marker-container">
          <div class="driver-marker-pin status-${driver.status}" title="${driver.name} (${driver.vehicle}) • ${getStatusLabel(driver.status)}">
            <span>${vehicleEmoji}</span>
          </div>
          <div class="driver-marker-label">${firstName}</div>
        </div>
      `;

      const customIcon = L.divIcon({
        className: 'driver-custom-marker',
        html: markerHtml,
        iconSize: [36, 48],
        iconAnchor: [18, 40],
        popupAnchor: [0, -38]
      });

      const marker = L.marker([driver.lat, driver.lon], {
        icon: customIcon,
        draggable: true,
        title: `${driver.name} (${driver.vehicle}) - Arrastra para mover`
      });

      marker.on('dragend', (e) => {
        const newLatLng = e.target.getLatLng();
        driver.lat = newLatLng.lat;
        driver.lon = newLatLng.lng;
        saveDrivers();

        const insideCp = findCpContainingPoint(driver.lat, driver.lon);
        const cpInfo = insideCp ? ` (en CP ${insideCp})` : '';

        showToast(`📍 Posición de ${driver.name} actualizada${cpInfo}`);
        requestDriverAddress(driver);

        const active = lockedCp || hoveredCp;
        if (active) {
          const center = getCpCenter(active);
          if (center) {
            updateOptimalDriverDisplay(center[0], center[1], active);
          }
        }
        renderDriversDrawer(currentDriverFilter);

        if (typeof broadcastFleetEvent === 'function') {
          broadcastFleetEvent({
            type: 'GPS_UPDATE',
            driverId: driver.id,
            lat: driver.lat,
            lon: driver.lon,
            accuracy: 5
          });
        }
      });

      marker.bindPopup(() => {
        const baseKitchen = COCINAS.find(c => c.id === driver.kitchenId);
        const baseName = baseKitchen ? baseKitchen.name : 'Central';
        const sig = getDriverSignalInfo(driver);
        const orderInfo = renderOrderStatusHtml(driver);

        return `
          <div style="min-width: 210px; color:#fff; font-family: 'Inter', sans-serif;">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px; gap:8px;">
              <b style="font-size:14px;">${driver.name}</b>
              <span class="driver-status-pill status-${driver.status}">${getStatusLabel(driver.status)}</span>
            </div>
            <div style="font-size:12px; color:#cbd5e1; line-height:1.6;">
              <div>🛵 <b>Vehículo:</b> ${driver.vehicle}</div>
              <div>🍳 <b>Base:</b> ${baseName}</div>
              <div style="color:${sig.color}; font-weight:700;">📡 ${sig.label}</div>
              <div style="margin:4px 0; padding:5px 8px; background:rgba(56,189,248,0.15); border:1px solid rgba(56,189,248,0.35); border-radius:6px; color:#e0f2fe;">📍 <b>Está en:</b> <span data-driver-address="${driver.id}">${getDriverAddressText(driver)}</span></div>
              <div>⚡ <b>Velocidad:</b> ${driver.speed || 0} km/h ${driver.battery !== undefined && driver.battery !== null ? `• 🔋 ${driver.battery}%` : ''}</div>
              ${driver.phone ? `<div>📞 <b>Teléfono:</b> <a href="tel:${driver.phone}" style="color:#38bdf8; text-decoration:none;">${driver.phone}</a></div>` : ''}
              ${orderInfo}
            </div>
            <div style="margin-top:10px; display:flex; gap:6px;">
              <button class="btn-assign-order" style="flex:1;" onclick="window.openAssignOrder('${driver.id}')">
                📦 Asignar pedido
              </button>
              <button onclick="window.cycleDriverStatus('${driver.id}')" style="flex:1; background:#22c55e; color:#052e16; border:none; padding:6px 10px; border-radius:5px; font-size:11px; font-weight:700; cursor:pointer;">
                🔄 Cambiar Estado
              </button>
            </div>
          </div>
        `;
      }, {
        className: 'glass-popup',
        closeButton: true,
        // Que la ficha no quede debajo de la barra superior al abrirse
        autoPanPaddingTopLeft: L.point(20, 90),
        autoPanPaddingBottomRight: L.point(20, 20)
      });

      marker.addTo(driversLayerGroup);
      driverMarkers[driver.id] = marker;
      requestDriverAddress(driver);
    });
  }

  window.cycleDriverStatus = function(driverId) {
    const driver = drivers.find(d => d.id === driverId);
    if (!driver) return;

    if (driver.status === 'disponible') {
      driver.status = 'en_reparto';
    } else if (driver.status === 'en_reparto') {
      driver.status = 'en_cocina';
      driver.currentOrder = null;
    } else if (driver.status === 'en_cocina') {
      driver.status = 'disponible';
      driver.currentOrder = null;
    } else {
      driver.status = 'disponible';
    }

    saveDrivers();
    renderDriverMarkers();
    renderDriversDrawer(currentDriverFilter);

    if (typeof broadcastFleetEvent === 'function') {
      broadcastFleetEvent({
        type: 'STATUS_UPDATE',
        driverId: driver.id,
        status: driver.status
      });
    }

    const active = lockedCp || hoveredCp;
    if (active) {
      const center = getCpCenter(active);
      if (center) {
        updateOptimalDriverDisplay(center[0], center[1], active);
      }
    }

    showToast(`Estado de ${driver.name}: ${getStatusLabel(driver.status)}`);
  };

  function calculateDriverDistances(targetLat, targetLon) {
    const targetPoint = L.latLng(targetLat, targetLon);

    return drivers.map(driver => {
      const driverPoint = L.latLng(driver.lat, driver.lon);
      const meters = targetPoint.distanceTo(driverPoint);
      const km = meters / 1000;

      let penalty = 1.0;
      if (driver.status === 'en_cocina') penalty = 1.2;
      else if (driver.status === 'en_reparto') penalty = 2.5;
      else if (driver.status === 'inactivo') penalty = 10.0;

      const score = meters * penalty;

      return {
        ...driver,
        meters: Math.round(meters),
        kmText: km < 1 ? `${Math.round(meters)} m` : `${km.toFixed(1)} km`,
        score
      };
    }).sort((a, b) => a.score - b.score);
  }

  function getOptimalDriver(targetLat, targetLon) {
    const ranked = calculateDriverDistances(targetLat, targetLon);
    return ranked.length > 0 ? ranked[0] : null;
  }

  function updateOptimalDriverDisplay(lat, lon, cp) {
    if (!hudDriverCard) return null;

    const optimal = getOptimalDriver(lat, lon);
    currentOptimalDriver = optimal;

    if (!optimal) {
      hudDriverCard.style.display = 'none';
      return null;
    }

    hudDriverCard.style.display = 'flex';
    if (hudDriverName) hudDriverName.textContent = optimal.name;
    if (hudDriverDist) hudDriverDist.textContent = optimal.kmText;

    if (hudDriverStatusBadge) {
      hudDriverStatusBadge.className = `driver-status-pill status-${optimal.status}`;
      hudDriverStatusBadge.textContent = getStatusLabel(optimal.status);
    }

    if (hudDriverInfo) {
      const baseKitchen = COCINAS.find(c => c.id === optimal.kitchenId);
      const baseName = baseKitchen ? baseKitchen.name : 'Central';
      hudDriverInfo.textContent = `${optimal.vehicle} • Base: ${baseName}`;
    }

    if (hudAssignDriverBtn) {
      if (optimal.status === 'en_reparto') {
        hudAssignDriverBtn.innerHTML = '<span>⚠️ En Reparto (Reasignar)</span>';
      } else {
        hudAssignDriverBtn.innerHTML = '<span>✅ Asignar Pedido</span>';
      }
      hudAssignDriverBtn.onclick = (e) => {
        e.stopPropagation();
        openAssignOrderModal(optimal.id, { cp });
      };
    }

    if (hudLocateDriverBtn) {
      hudLocateDriverBtn.onclick = (e) => {
        e.stopPropagation();
        locateDriver(optimal.id);
      };
    }

    return optimal;
  }

  function assignDriverToOrder(driverId, cp) {
    const driver = drivers.find(d => d.id === driverId);
    if (!driver) return;

    const data = cpDataIndex[cp];
    const zoneName = data ? data.zona.split('(')[0].trim() : `CP ${cp}`;

    driver.status = 'en_reparto';
    driver.currentOrder = {
      cp: cp,
      address: zoneName,
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    };

    saveDrivers();
    renderDriverMarkers();
    renderDriversDrawer(currentDriverFilter);

    if (typeof broadcastFleetEvent === 'function') {
      broadcastFleetEvent({
        type: 'ORDER_ASSIGNED',
        driverId: driver.id,
        order: driver.currentOrder
      });
    }

    const center = getCpCenter(cp);
    if (center) {
      updateOptimalDriverDisplay(center[0], center[1], cp);
    }

    showToast(`🛵 ¡Pedido en CP ${cp} asignado a ${driver.name}!`);
  }

  function locateDriver(driverId) {
    const driver = drivers.find(d => d.id === driverId);
    if (!driver) return;

    map.flyTo([driver.lat, driver.lon], 16, { duration: 0.8 });

    setTimeout(() => {
      if (driverMarkers[driver.id]) {
        driverMarkers[driver.id].openPopup();
      }
    }, 850);
  }

  function renderDriversDrawer(filter = 'all') {
    currentDriverFilter = filter;
    if (!driversList) return;

    updateDriverBadges();

    document.querySelectorAll('.driver-filter-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.filter === filter);
    });

    const filtered = drivers.filter(d => {
      if (filter === 'all') return true;
      return d.status === filter;
    });

    if (filtered.length === 0) {
      if (drivers.length === 0) {
        driversList.innerHTML = `
          <div style="padding: 30px 16px; text-align: center; color: var(--text-muted);">
            <div style="font-size: 38px; margin-bottom: 8px;">🛵</div>
            <b style="color: #fff; font-size: 14px; display: block; margin-bottom: 6px;">No hay repartidores activos</b>
            <p style="margin: 0; line-height: 1.5; color: #94a3b8; font-size: 12px;">
              Los repartidores se mostrarán aquí y en el mapa automáticamente cuando se registren o inicien sesión desde el portal móvil.
            </p>
          </div>
        `;
      } else {
        driversList.innerHTML = `
          <div style="padding: 24px; text-align: center; color: var(--text-muted); font-size: 13px;">
            No hay repartidores con estado "${getStatusLabel(filter)}"
          </div>
        `;
      }
      return;
    }

    driversList.innerHTML = filtered.map(driver => {
      const baseKitchen = COCINAS.find(c => c.id === driver.kitchenId);
      const baseName = baseKitchen ? baseKitchen.name : 'Central';
      const sig = getDriverSignalInfo(driver);
      const orderHtml = renderOrderStatusHtml(driver);

      return `
        <div class="driver-card" data-driver-id="${driver.id}">
          <div class="driver-card-top">
            <div class="driver-name-title">
              <span>${getVehicleIcon(driver.vehicle)}</span>
              <span>${driver.name}</span>
            </div>
            <span class="driver-status-pill status-${driver.status}">
              ${getStatusLabel(driver.status)}
            </span>
          </div>

          <div class="driver-card-meta">
            <div>🛵 <b>Vehículo:</b> ${driver.vehicle}</div>
            <div>🍳 <b>Base:</b> ${baseName}</div>
            <div style="color:${sig.color}; font-size:11px; font-weight:700;">📡 ${sig.label}</div>
            <div style="color:#7dd3fc; font-size:11px;">📍 <b>Está en:</b> <span data-driver-address="${driver.id}">${getDriverAddressText(driver)}</span></div>
            <div style="color:#86efac; font-size:11px;">⚡ <b>Velocidad:</b> ${driver.speed || 0} km/h ${driver.battery !== undefined && driver.battery !== null ? `• 🔋 <b>Bat:</b> ${driver.battery}%` : ''}</div>
            ${driver.phone ? `<div>📞 <b>Teléfono:</b> <a href="tel:${driver.phone}" style="color: #38bdf8; text-decoration:none;">${driver.phone}</a></div>` : ''}
            ${orderHtml}
          </div>

          <div class="driver-card-actions">
            <button class="driver-cycle-status-btn" onclick="window.cycleDriverStatus('${driver.id}')" title="Cambiar disponibilidad">
              🔄 Cambiar Estado
            </button>
            <div style="display:flex; align-items:center; gap:8px;">
              <button class="btn-assign-order" onclick="window.openAssignOrder('${driver.id}')" title="Enviar un pedido a su móvil">
                📦 Asignar
              </button>
              <button class="driver-locate-btn" onclick="window.locateDriverFromList('${driver.id}')" title="Ver en el mapa">
                📍 Localizar
              </button>
              ${driver.isCustom ? `
                <button onclick="window.deleteDriver('${driver.id}')" style="background:transparent; border:none; color:#ef4444; font-size:13px; cursor:pointer;" title="Eliminar de la flota">
                  🗑️
                </button>
              ` : ''}
            </div>
          </div>
        </div>
      `;
    }).join('');
  }

  window.locateDriverFromList = function(driverId) {
    locateDriver(driverId);
  };

  window.deleteDriver = function(driverId) {
    drivers = drivers.filter(d => d.id !== driverId);
    if (driverTrails[driverId]) {
      map.removeLayer(driverTrails[driverId]);
      delete driverTrails[driverId];
    }
    saveDrivers();
    renderDriverMarkers();
    renderDriversDrawer(currentDriverFilter);
    showToast('Repartidor retirado de la flota');
  };

  // =========================================================================
  // SINCRONIZACIÓN EN TIEMPO REAL (BROADCASTCHANNEL + MQTT WEBSOCKETS + P2P)
  // =========================================================================

  const FLEET_CHANNEL_NAME = 'madrid_delivery_fleet_sync_v1';
  const fleetChannel = (typeof BroadcastChannel !== 'undefined') ? new BroadcastChannel(FLEET_CHANNEL_NAME) : null;
  let mqttClient = null;
  const MQTT_BROKER_URL = 'wss://broker.emqx.io:8084/mqtt';
  const MQTT_TOPIC = 'madrid_fleet_sync_channel_v1/events';
  const TRACCAR_BRIDGE_URL = window.CD_BRIDGE_URL || 'https://traccar-bridge.onrender.com';
  const DRIVER_GPS_INTERVAL_MS = 10000; // Forzar lectura y envío cada 10 segundos

  // =========================================================================
  // PEDIDOS: asignar desde el mapa -> servidor -> notificación en la APK
  // =========================================================================
  const ORDER_OPEN_STATUSES = new Set(['pending', 'sent', 'received']);

  function escapeHtml(value) {
    return (value === undefined || value === null ? '' : String(value))
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatClock(ts) {
    return ts ? new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
  }

  function orderStatusInfo(order) {
    switch (order.status) {
      case 'pending':
        return { text: '📨 Enviado • esperando a que le llegue al móvil', cls: 'st-pending' };
      case 'sent':
        return { text: `📲 Le llegó al móvil a las ${formatClock(order.sentAt)} • aún no lo ha confirmado`, cls: 'st-sent' };
      case 'received':
        return { text: `👍 Confirmado por el repartidor a las ${formatClock(order.receivedAt)}`, cls: 'st-received' };
      case 'delivered':
        return { text: `✅ Entregado a las ${formatClock(order.deliveredAt)}`, cls: 'st-received' };
      case 'cancelled':
        return { text: '❌ Cancelado', cls: 'st-pending' };
      default:
        return { text: '📦 En curso', cls: 'st-pending' };
    }
  }

  /** Recuadro con el pedido en curso para la ficha del mapa y la lista de repartidores */
  function renderOrderStatusHtml(driver) {
    const order = driver.currentOrder;
    if (!order) return '';
    if (!order.id) {
      // Pedido antiguo (antes de las notificaciones): solo zona y hora
      return `<div class="order-status-box">📦 <b>En ruta:</b> CP ${escapeHtml(order.cp)} (${escapeHtml(order.address || 'Entrega')}) ${order.time ? '• ' + escapeHtml(order.time) : ''}</div>`;
    }
    const st = orderStatusInfo(order);
    return `
      <div class="order-status-box ${st.cls}">
        <div>📦 <b>${order.ref ? escapeHtml(order.ref) : 'Pedido'}</b> • asignado ${escapeHtml(formatClock(order.createdAt))}</div>
        <div>📍 ${escapeHtml(order.address)}</div>
        ${order.note ? `<div>📝 ${escapeHtml(order.note)}</div>` : ''}
        <div class="order-status-line">${st.text}</div>
        <button type="button" class="order-cancel-link" onclick="event.stopPropagation(); window.cancelDriverOrder('${escapeHtml(order.id)}')">Cancelar pedido</button>
      </div>`;
  }

  /** Aplica un pedido del servidor al repartidor correspondiente. Devuelve true si algo cambió. */
  function applyOrderToDriver(order) {
    if (!order || !order.id) return false;
    const driver = findMatchingDriver(order.driverId, order.driverName);
    if (!driver) return false;
    const current = driver.currentOrder;

    if (ORDER_OPEN_STATUSES.has(order.status)) {
      const isSame = current && current.id === order.id;
      const isNewer = !current || !current.id || (order.createdAt || 0) >= (current.createdAt || 0);
      if (!isSame && !isNewer) return false;
      if (isSame && current.status === order.status) return false;
      driver.currentOrder = { ...order, time: formatClock(order.createdAt) };
      driver.status = 'en_reparto';
      return true;
    }

    // Entregado o cancelado: se libera al repartidor si era su pedido en curso
    if (current && current.id === order.id) {
      driver.currentOrder = null;
      if (driver.status === 'en_reparto') driver.status = 'disponible';
      return true;
    }
    return false;
  }

  function refreshAfterOrderChange() {
    saveDrivers();
    renderDriverMarkers();
    renderDriversDrawer(currentDriverFilter);
  }

  async function syncOrdersFromBridge() {
    try {
      const res = await fetch(`${TRACCAR_BRIDGE_URL}/api/orders?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (!data || !Array.isArray(data.orders)) return;
      let changed = false;
      data.orders
        .slice()
        .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
        .forEach(o => { if (applyOrderToDriver(o)) changed = true; });
      if (changed) refreshAfterOrderChange();
    } catch (err) {
      // Silencioso si el servidor está despertando o sin conexión
    }
  }

  // --- Ventana "Asignar pedido" ---
  const orderModal = document.getElementById('order-modal');
  const orderForm = document.getElementById('order-form');
  const orderDriverSelect = document.getElementById('order-driver');
  const orderRefInput = document.getElementById('order-ref');
  const orderAddressInput = document.getElementById('order-address');
  const orderNoteInput = document.getElementById('order-note');
  const orderModalError = document.getElementById('order-modal-error');
  const orderModalSubmit = document.getElementById('order-modal-submit');
  let orderPrefillCoords = null; // { address, lat, lon } si la dirección viene del buscador

  function closeAssignOrderModal() {
    if (orderModal) orderModal.style.display = 'none';
  }

  function openAssignOrderModal(driverId, prefill = {}) {
    if (!orderModal) return;
    if (drivers.length === 0) {
      showToast('No hay repartidores conectados a los que asignar un pedido');
      return;
    }

    orderDriverSelect.innerHTML = drivers.map(d => {
      const sig = getDriverSignalInfo(d);
      const busy = d.currentOrder ? ' • ya tiene un pedido' : '';
      return `<option value="${escapeHtml(d.id)}">${escapeHtml(d.name)} — ${escapeHtml(getStatusLabel(d.status))}${busy} (${escapeHtml(sig.label)})</option>`;
    }).join('');
    if (driverId) orderDriverSelect.value = driverId;

    // Si se acaba de buscar una dirección (y es de la misma zona), se propone como destino
    const searched = lastSearchedAddress && (!prefill.cp || lastSearchedAddress.cp === prefill.cp) ? lastSearchedAddress : null;
    const address = prefill.address || (searched ? searched.name : '');
    orderPrefillCoords = searched && address === searched.name ? { address, lat: searched.lat, lon: searched.lon } : null;

    orderRefInput.value = '';
    orderAddressInput.value = address;
    orderNoteInput.value = '';
    orderModalError.textContent = '';
    orderModalSubmit.disabled = false;
    orderModalSubmit.textContent = 'Enviar al repartidor';
    orderModal.dataset.cp = prefill.cp || '';
    orderModal.style.display = 'flex';
    setTimeout(() => (address ? orderRefInput : orderAddressInput).focus(), 50);
  }

  window.openAssignOrder = function(driverId) {
    openAssignOrderModal(driverId);
  };

  window.cancelDriverOrder = async function(orderId) {
    if (!orderId || !confirm('¿Cancelar este pedido? Al repartidor le llegará un aviso de cancelación.')) return;
    try {
      const res = await fetch(`${TRACCAR_BRIDGE_URL}/api/orders/cancel?id=${encodeURIComponent(orderId)}`, { cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.order) throw new Error(data.error || `HTTP ${res.status}`);
      if (applyOrderToDriver(data.order)) refreshAfterOrderChange();
      showToast('❌ Pedido cancelado');
    } catch (err) {
      showToast('⚠️ No se pudo cancelar el pedido. Inténtalo de nuevo.');
    }
  };

  if (orderModal) {
    document.getElementById('order-modal-close').addEventListener('click', closeAssignOrderModal);
    document.getElementById('order-modal-cancel').addEventListener('click', closeAssignOrderModal);
    orderModal.addEventListener('click', (e) => {
      if (e.target === orderModal) closeAssignOrderModal();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && orderModal.style.display !== 'none') closeAssignOrderModal();
    });

    orderForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const driver = drivers.find(d => d.id === orderDriverSelect.value);
      const address = orderAddressInput.value.trim();
      if (!driver) {
        orderModalError.textContent = 'Elige un repartidor.';
        return;
      }
      if (!address) {
        orderModalError.textContent = 'Escribe la dirección de entrega.';
        orderAddressInput.focus();
        return;
      }

      const payload = {
        driverId: driver.id,
        driverName: driver.name,
        ref: orderRefInput.value.trim(),
        address,
        note: orderNoteInput.value.trim(),
        cp: orderModal.dataset.cp || ''
      };
      if (orderPrefillCoords && orderPrefillCoords.address === address) {
        payload.lat = orderPrefillCoords.lat;
        payload.lon = orderPrefillCoords.lon;
      }

      orderModalError.textContent = '';
      orderModalSubmit.disabled = true;
      orderModalSubmit.textContent = 'Enviando...';
      // Render (plan gratuito) puede tardar ~1 min si estaba dormido
      const slowHint = setTimeout(() => {
        orderModalError.textContent = 'El servidor está despertando, puede tardar hasta un minuto...';
      }, 6000);
      const controller = new AbortController();
      const abortTimer = setTimeout(() => controller.abort(), 75000);

      try {
        const res = await fetch(`${TRACCAR_BRIDGE_URL}/api/orders`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: controller.signal
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.order) throw new Error(data.error || `HTTP ${res.status}`);

        applyOrderToDriver(data.order);
        refreshAfterOrderChange();
        closeAssignOrderModal();
        const sig = getDriverSignalInfo(driver);
        showToast(sig.isStale
          ? `📨 Pedido guardado para ${driver.name}. Le llegará cuando inicie el turno en la APK.`
          : `📨 Pedido enviado a ${driver.name}. Le llegará en unos segundos.`);
      } catch (err) {
        orderModalError.textContent = err.name === 'AbortError'
          ? 'El servidor no responde. Revisa la conexión e inténtalo de nuevo.'
          : `No se pudo enviar el pedido (${err.message}). Inténtalo de nuevo.`;
        orderModalSubmit.disabled = false;
        orderModalSubmit.textContent = 'Enviar al repartidor';
      } finally {
        clearTimeout(slowHint);
        clearTimeout(abortTimer);
      }
    });
  }

  /**
   * Sincroniza repartidores activos desde el servidor puente HTTP cada 10s
   * (respaldo ante cortes MQTT y mantiene despierto el puente en Render).
   */
  async function syncWithTraccarBridge() {
    try {
      const res = await fetch(`${TRACCAR_BRIDGE_URL}/api/drivers?t=${Date.now()}`, {
        method: 'GET',
        cache: 'no-store'
      });
      if (!res.ok) return;
      const data = await res.json();
      if (!data || !Array.isArray(data.drivers)) return;

      for (const d of data.drivers) {
        const existing = findMatchingDriver(d.driverId, d.driverName);
        const incomingTs = d.timestamp || Date.now();
        const activeStateChanged = d.isGpsActive !== undefined && existing && d.isGpsActive !== existing.isGpsActive;
        if (!existing || incomingTs > (existing.lastGpsTime || 0) || activeStateChanged) {
          handleIncomingFleetEvent(d);
        }
      }
    } catch (err) {
      // Silencioso si el puente está despertando o sin conexión
    }
    // Estados de los pedidos (respaldo por si se pierde algún aviso en vivo)
    await syncOrdersFromBridge();
  }

  function initRealtimeSync() {
    // 1. Escuchar en BroadcastChannel (Sincronización instantánea entre pestañas)
    if (fleetChannel) {
      fleetChannel.onmessage = (event) => {
        if (event && event.data) {
          handleIncomingFleetEvent(event.data);
        }
      };
    }

    // 2. Escuchar cambios de localStorage (soporte multitab legacy)
    window.addEventListener('storage', (e) => {
      if (e.key === 'madrid_sync_event' && e.newValue) {
        try {
          const parsed = JSON.parse(e.newValue);
          handleIncomingFleetEvent(parsed);
        } catch (err) {}
      }
    });

    // 3. Conexión MQTT en Tiempo Real para móviles y distintos dispositivos
    if (window.mqtt && typeof window.mqtt.connect === 'function') {
      try {
        const clientId = 'madrid_client_' + Math.random().toString(16).substring(2, 10);
        mqttClient = window.mqtt.connect(MQTT_BROKER_URL, {
          clientId: clientId,
          keepalive: 30,
          reconnectPeriod: 4000,
          connectTimeout: 8000
        });

        mqttClient.on('connect', () => {
          console.log('📡 MQTT Realtime conectado:', clientId);
          mqttClient.subscribe(MQTT_TOPIC, (err) => {
            if (!err) console.log('📡 Suscrito al canal de flota:', MQTT_TOPIC);
          });
          updateSyncStatusPill('Conectado en la nube (MQTT + P2P)', true);
        });

        mqttClient.on('message', (topic, payload) => {
          try {
            const data = JSON.parse(payload.toString());
            if (data.senderId !== clientId) {
              handleIncomingFleetEvent(data);
            }
          } catch (e) {}
        });

        mqttClient.on('error', (err) => {
          console.warn('MQTT Connection notice:', err);
          updateSyncStatusPill('Modo local (P2P Activo)', false);
        });
      } catch (e) {
        console.warn('MQTT initialization bypassed:', e);
      }
    }

    // 4. Sincronización HTTP cada 10s con el puente Traccar y actualización visual de señal
    syncWithTraccarBridge();
    setInterval(syncWithTraccarBridge, DRIVER_GPS_INTERVAL_MS);
    setInterval(() => {
      if (driversDrawer && !driversDrawer.classList.contains('collapsed')) {
        renderDriversDrawer(currentDriverFilter);
      }
    }, 5000);
  }

  function broadcastFleetEvent(eventData) {
    const enriched = {
      ...eventData,
      timestamp: Date.now(),
      senderId: (mqttClient && mqttClient.options) ? mqttClient.options.clientId : 'local'
    };

    if (fleetChannel) {
      fleetChannel.postMessage(enriched);
    }

    try {
      localStorage.setItem('madrid_sync_event', JSON.stringify(enriched));
    } catch (e) {}

    if (mqttClient && mqttClient.connected) {
      mqttClient.publish(MQTT_TOPIC, JSON.stringify(enriched));
    }
  }

  function updateDriverLiveTrail(driverId, lat, lon) {
    if (!driverTrails[driverId]) {
      driverTrails[driverId] = L.polyline([[lat, lon]], {
        color: '#22c55e',
        weight: 3.5,
        opacity: 0.85,
        dashArray: '6, 6',
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(map);
      return;
    }

    const trail = driverTrails[driverId];
    const pts = trail.getLatLngs();
    if (pts.length > 0) {
      const lastPt = pts[pts.length - 1];
      if (lastPt.distanceTo(L.latLng(lat, lon)) < 5) {
        return; // Evitar duplicar puntos idénticos cuando el repartidor está detenido cada 10s
      }
    }
    trail.addLatLng([lat, lon]);
    if (trail.getLatLngs().length > 50) {
      const updated = trail.getLatLngs();
      updated.shift();
      trail.setLatLngs(updated);
    }
  }

  function handleIncomingFleetEvent(data) {
    if (!data || !data.type) return;

    // Orden de reseteo y limpieza de la flota
    if (data.type === 'FLEET_RESET' || data.type === 'CLEAR_ALL_DRIVERS') {
      clearAllFleetLocations(false);
      showToast('🧹 Todas las ubicaciones anteriores han sido limpiadas.');
      return;
    }

    if (data.type === 'DRIVER_REGISTERED' && data.driver) {
      const reg = data.driver;
      const exists = drivers.some(d => d.id === reg.id || d.name.toLowerCase() === (reg.name || '').toLowerCase());
      if (!exists) {
        drivers.push({
          ...reg,
          source: reg.source || 'web_portal'
        });
        saveDrivers();
        renderDriverMarkers();
        renderDriversDrawer(currentDriverFilter);
        showToast(`🛵 Nuevo repartidor registrado: ${reg.name}`);
      }
      return;
    }

    // Recibir ubicaciones desde Traccar Client APK, Portal Móvil o APK personalizada
    if (data.type === 'GPS_UPDATE') {
      const incomingSource = data.source || 'web_portal';
      if (!ALLOWED_GPS_SOURCES.has(incomingSource)) {
        return;
      }

      const incomingName = data.driverName || (data.driver && data.driver.name) || '';
      const validKitchen = data.kitchenId && COCINAS.some(c => c.id === data.kitchenId) ? data.kitchenId : null;
      let driver = findMatchingDriver(data.driverId, incomingName);

      if (!driver && data.driver) {
        driver = { ...data.driver, source: incomingSource };
        drivers.push(driver);
        saveDrivers();
      } else if (!driver && data.driverId) {
        // Auto-registro instantáneo del repartidor al emitir desde la app Traccar / APK
        const formattedName = formatDriverDisplayName(data.driverId, incomingName);
        driver = {
          id: data.driverId,
          name: formattedName,
          vehicle: data.vehicle || 'Moto 🛵',
          status: data.isGpsActive === false ? 'inactivo' : 'disponible',
          kitchenId: validKitchen || 'norte',
          lat: data.lat,
          lon: data.lon,
          accuracy: data.accuracy || 10,
          speed: data.speed || 0,
          heading: data.heading || 0,
          phone: '',
          currentOrder: null,
          createdAt: Date.now(),
          isGpsActive: data.isGpsActive !== false,
          lastGpsTime: Math.min(Date.now(), data.timestamp || Date.now()),
          source: incomingSource
        };
        drivers.push(driver);
        saveDrivers();
        renderDriverMarkers();
        renderDriversDrawer(currentDriverFilter);
        showToast(`🛵 ¡Repartidor conectado (${incomingSource === 'web_portal' ? 'Web' : 'APK'}): ${formattedName}!`);
        if (map && !isNaN(data.lat) && !isNaN(data.lon)) {
          map.panTo([data.lat, data.lon]);
        }
      }

      if (driver) {
        const eventTs = Math.min(Date.now(), data.timestamp || Date.now());
        const incomingGpsActive = data.isGpsActive !== false;
        const activeStateChanged = driver.isGpsActive !== incomingGpsActive;
        if (driver.lastGpsTime && eventTs < driver.lastGpsTime && !activeStateChanged) {
          return; // Ignorar paquetes más antiguos que la última señal recibida
        }

        let needsMarkerRefresh = false;
        const nextName = incomingName ? formatDriverDisplayName(data.driverId, incomingName) : null;
        if (nextName && nextName !== driver.name) {
          driver.name = nextName;
          needsMarkerRefresh = true;
        }
        if (data.vehicle && data.vehicle !== driver.vehicle) {
          driver.vehicle = data.vehicle;
          needsMarkerRefresh = true;
        }
        if (validKitchen && validKitchen !== driver.kitchenId) {
          driver.kitchenId = validKitchen;
        }
        if (incomingGpsActive && driver.status === 'inactivo') {
          driver.status = 'disponible';
          needsMarkerRefresh = true;
        }

        driver.lat = data.lat;
        driver.lon = data.lon;
        driver.accuracy = data.accuracy;
        driver.speed = data.speed || 0;
        driver.heading = data.heading || 0;
        if (data.battery !== undefined && data.battery !== null) {
          driver.battery = data.battery;
        }
        driver.source = incomingSource;
        driver.isGpsActive = incomingGpsActive;
        driver.lastGpsTime = Math.max(driver.lastGpsTime || 0, eventTs);
        saveDrivers();

        let marker = driverMarkers[driver.id];
        if (marker && !needsMarkerRefresh) {
          marker.setLatLng([data.lat, data.lon]);
        } else {
          renderDriverMarkers();
        }

        // Trazar estela de la ruta recorrida en vivo
        updateDriverLiveTrail(driver.id, data.lat, data.lon);
        requestDriverAddress(driver);

        const active = lockedCp || hoveredCp;
        if (active) {
          const center = getCpCenter(active);
          if (center) {
            updateOptimalDriverDisplay(center[0], center[1], active);
          }
        }
        renderDriversDrawer(currentDriverFilter);
      }
    } else if (data.type === 'GPS_PAUSED') {
      const driver = findMatchingDriver(data.driverId, data.driverName);
      if (driver) {
        driver.isGpsActive = false;
        saveDrivers();
        renderDriversDrawer(currentDriverFilter);
      }
    } else if (data.type === 'STATUS_UPDATE') {
      const driver = findMatchingDriver(data.driverId);
      if (driver) {
        driver.status = data.status;
        saveDrivers();
        renderDriverMarkers();
        renderDriversDrawer(currentDriverFilter);

        if (activeLoggedDriver && activeLoggedDriver.id === driver.id) {
          activeLoggedDriver.status = data.status;
          updateDriverStatusGridUI(data.status);
        }
      }
    } else if (data.type === 'ORDER_STATUS' && data.order) {
      // Avisos del servidor: el pedido llegó al móvil, el repartidor lo confirmó o se canceló
      const driver = findMatchingDriver(data.order.driverId, data.order.driverName);
      if (applyOrderToDriver(data.order)) {
        refreshAfterOrderChange();
        if (driver && data.order.status === 'sent') {
          showToast(`📲 El pedido ya le llegó al móvil de ${driver.name}`);
        } else if (driver && data.order.status === 'received') {
          showToast(`👍 ${driver.name} ha confirmado el pedido`);
        }
      }
    } else if (data.type === 'ORDER_ASSIGNED' && data.order && data.order.id) {
      // Pedido creado en el servidor (desde este u otro equipo)
      if (applyOrderToDriver(data.order)) refreshAfterOrderChange();
    } else if (data.type === 'ORDER_ASSIGNED') {
      const driver = findMatchingDriver(data.driverId);
      if (driver) {
        driver.status = 'en_reparto';
        driver.currentOrder = data.order;
        saveDrivers();
        renderDriverMarkers();
        renderDriversDrawer(currentDriverFilter);

        if (activeLoggedDriver && activeLoggedDriver.id === driver.id) {
          activeLoggedDriver.status = 'en_reparto';
          activeLoggedDriver.currentOrder = data.order;
          renderDriverPortalOrder();
          updateDriverStatusGridUI('en_reparto');
          showToast(`📦 ¡Nuevo pedido asignado para CP ${data.order.cp}!`);
        }
      }
    } else if (data.type === 'ORDER_DELIVERED') {
      const driver = findMatchingDriver(data.driverId);
      if (driver) {
        driver.status = 'disponible';
        driver.currentOrder = null;
        saveDrivers();
        renderDriverMarkers();
        renderDriversDrawer(currentDriverFilter);
        showToast(`✅ ${driver.name} ha marcado su pedido como ENTREGADO`);
      }
    }
  }

  function updateSyncStatusPill(text, isOnline) {
    const statusEl = document.getElementById('driver-sync-status');
    if (statusEl) {
      statusEl.textContent = text;
      statusEl.style.color = isOnline ? '#86efac' : '#cbd5e1';
    }
  }

  // =========================================================================
  // PORTAL DEL REPARTIDOR Y CONTROL DE PERMISOS DE UBICACIÓN
  // =========================================================================

  let activeLoggedDriver = null;
  let driverGpsWatchId = null;
  let isGpsSharingEnabled = false;
  let driverMiniMap = null;
  let driverMiniMarker = null;

  const btnDriverPortal = document.getElementById('btn-driver-portal');
  const driverLoginModal = document.getElementById('driver-login-modal');
  const closeDriverLoginModal = document.getElementById('close-driver-login-modal');
  const loginDriverSelect = document.getElementById('login-driver-select');
  const loginDriverPin = document.getElementById('login-driver-pin');
  const loginRememberMe = document.getElementById('login-remember-me');
  const btnSubmitDriverLogin = document.getElementById('btn-submit-driver-login');
  const btnCopyDriverLink = document.getElementById('btn-copy-driver-link');

  const driverPortalScreen = document.getElementById('driver-portal-screen');
  const driverAppAvatar = document.getElementById('driver-app-avatar');
  const driverAppName = document.getElementById('driver-app-name');
  const driverAppMeta = document.getElementById('driver-app-meta');
  const driverAppExitBtn = document.getElementById('driver-app-exit-btn');

  // Control 1: Turno
  const btnToggleShift = document.getElementById('btn-toggle-shift');
  const shiftStatusBadge = document.getElementById('shift-status-badge');
  const shiftBtnIcon = document.getElementById('shift-btn-icon');
  const shiftBtnMain = document.getElementById('shift-btn-main');
  const shiftBtnSub = document.getElementById('shift-btn-sub');

  // Control 2: Ubicación GPS
  const radarStatusDot = document.getElementById('radar-status-dot');
  const locationBadgeStatus = document.getElementById('location-badge-status');
  const toggleGpsBtn = document.getElementById('toggle-gps-btn');
  const toggleGpsIcon = document.getElementById('toggle-gps-icon');
  const toggleGpsText = document.getElementById('toggle-gps-text');
  const toggleGpsSubtext = document.getElementById('toggle-gps-subtext');
  const locationTelemetry = document.getElementById('location-telemetry');
  const telemetryCp = document.getElementById('telemetry-cp');
  const telemetryAccuracy = document.getElementById('telemetry-accuracy');
  const telemetrySpeed = document.getElementById('telemetry-speed');
  const telemetryTimestamp = document.getElementById('telemetry-timestamp');

  // Control 3: Actualizar Ubicación
  const btnForceRefreshGps = document.getElementById('btn-force-refresh-gps');
  const btnRefreshIcon = document.getElementById('btn-refresh-icon');
  const btnRefreshMain = document.getElementById('btn-refresh-main');
  const btnRefreshSub = document.getElementById('btn-refresh-sub');

  let driverGpsInterval = null;
  let driverWakeLock = null;
  let lastGpsSendTime = 0;
  let lastBridgePingTime = 0;
  let isForceRefreshing = false;
  const driverTrails = {}; // driverId -> L.polyline de ruta en vivo

  const driverOrderPanel = document.getElementById('driver-order-panel');

  const tabLoginModeBtn = document.getElementById('tab-login-mode-btn');
  const tabRegisterModeBtn = document.getElementById('tab-register-mode-btn');
  const driverLoginView = document.getElementById('driver-login-view');
  const driverRegisterView = document.getElementById('driver-register-view');
  const loginExistingContainer = document.getElementById('login-existing-container');
  const loginPinContainer = document.getElementById('login-pin-container');
  const loginNoDriversMsg = document.getElementById('login-no-drivers-msg');
  const loginRememberContainer = document.getElementById('login-remember-container');
  const loginShareLinkContainer = document.getElementById('login-share-link-container');
  const btnGotoRegisterView = document.getElementById('btn-goto-register-view');

  function switchDriverModalMode(mode) {
    if (mode === 'register') {
      if (tabLoginModeBtn) tabLoginModeBtn.classList.remove('active');
      if (tabRegisterModeBtn) tabRegisterModeBtn.classList.add('active');
      if (driverLoginView) driverLoginView.style.display = 'none';
      if (driverRegisterView) driverRegisterView.style.display = 'flex';
    } else {
      if (tabLoginModeBtn) tabLoginModeBtn.classList.add('active');
      if (tabRegisterModeBtn) tabRegisterModeBtn.classList.remove('active');
      if (driverLoginView) driverLoginView.style.display = 'flex';
      if (driverRegisterView) driverRegisterView.style.display = 'none';
      populateLoginDriverSelect();
    }
  }

  function populateLoginDriverSelect() {
    if (!loginDriverSelect) return;

    if (drivers.length === 0) {
      if (loginExistingContainer) loginExistingContainer.style.display = 'none';
      if (loginPinContainer) loginPinContainer.style.display = 'none';
      if (btnSubmitDriverLogin) btnSubmitDriverLogin.style.display = 'none';
      if (loginRememberContainer) loginRememberContainer.style.display = 'none';
      if (loginShareLinkContainer) loginShareLinkContainer.style.display = 'none';
      if (loginNoDriversMsg) loginNoDriversMsg.style.display = 'block';
    } else {
      if (loginExistingContainer) loginExistingContainer.style.display = 'block';
      if (loginPinContainer) loginPinContainer.style.display = 'block';
      if (btnSubmitDriverLogin) btnSubmitDriverLogin.style.display = 'flex';
      if (loginRememberContainer) loginRememberContainer.style.display = 'flex';
      if (loginShareLinkContainer) loginShareLinkContainer.style.display = 'block';
      if (loginNoDriversMsg) loginNoDriversMsg.style.display = 'none';

      loginDriverSelect.innerHTML = drivers.map(d => {
        const base = COCINAS.find(c => c.id === d.kitchenId);
        const baseName = base ? base.name : 'Central';
        return `<option value="${d.id}">${d.name} (${d.vehicle}) • Base: ${baseName}</option>`;
      }).join('');
    }
  }

  function openDriverLoginModal() {
    if (drivers.length === 0) {
      switchDriverModalMode('register');
    } else {
      switchDriverModalMode('login');
    }
    if (driverLoginModal) driverLoginModal.style.display = 'flex';
  }

  function closeDriverLogin() {
    if (driverLoginModal) driverLoginModal.style.display = 'none';
  }

  function loginAsDriver(driverId, remember = true) {
    const driver = drivers.find(d => d.id === driverId);
    if (!driver) return;

    activeLoggedDriver = driver;

    if (remember) {
      try {
        localStorage.setItem('madrid_logged_driver_id', driver.id);
      } catch (e) {}
    }

    closeDriverLogin();
    openDriverPortalScreen(driver);
  }

  function openDriverPortalScreen(driver) {
    if (!driverPortalScreen) return;

    driverPortalScreen.style.display = 'flex';
    document.body.style.overflow = 'hidden';

    if (driverAppAvatar) driverAppAvatar.textContent = getVehicleIcon(driver.vehicle);
    if (driverAppName) driverAppName.textContent = driver.name;

    const isShiftActive = (driver.status !== 'inactivo');
    updateDriverShiftUI(isShiftActive);
    renderDriverPortalOrder();

    // Si el turno está activo y no se está transmitiendo GPS, activarlo
    if (isShiftActive && !isGpsSharingEnabled) {
      startGpsSharing();
    }

    showToast(`👋 ¡Hola, ${driver.name.split(' ')[0]}! Módulo de repartidor listo.`);
  }

  function exitDriverPortal() {
    if (driverPortalScreen) driverPortalScreen.style.display = 'none';
    document.body.style.overflow = '';
  }

  // =========================================================================
  // CONTROL 1: INICIAR / FINALIZAR TURNO
  // =========================================================================
  function toggleDriverShift() {
    if (!activeLoggedDriver) return;

    const isCurrentlyActive = (activeLoggedDriver.status !== 'inactivo');

    if (isCurrentlyActive) {
      // Finalizar turno
      activeLoggedDriver.status = 'inactivo';
      saveDrivers();
      renderDriverMarkers();
      renderDriversDrawer(currentDriverFilter);
      stopGpsSharing();
      updateDriverShiftUI(false);

      broadcastFleetEvent({
        type: 'STATUS_UPDATE',
        driverId: activeLoggedDriver.id,
        status: 'inactivo'
      });

      showToast('🛑 Turno finalizado. Ahora estás fuera de servicio.');
    } else {
      // Iniciar turno
      activeLoggedDriver.status = 'disponible';
      saveDrivers();
      renderDriverMarkers();
      renderDriversDrawer(currentDriverFilter);
      updateDriverShiftUI(true);

      broadcastFleetEvent({
        type: 'STATUS_UPDATE',
        driverId: activeLoggedDriver.id,
        status: 'disponible'
      });

      startGpsSharing();
      showToast('🟢 ¡Turno iniciado! Ya estás en servicio para repartir.');
    }
  }

  function updateDriverShiftUI(isActive) {
    if (shiftStatusBadge) {
      if (isActive) {
        shiftStatusBadge.className = 'driver-pill pill-online';
        shiftStatusBadge.textContent = '🟢 En Turno';
      } else {
        shiftStatusBadge.className = 'driver-pill pill-offline';
        shiftStatusBadge.textContent = '⚪ Fuera de Turno';
      }
    }

    if (btnToggleShift) {
      if (isActive) {
        btnToggleShift.className = 'btn-action-mobile btn-shift-active';
        if (shiftBtnIcon) shiftBtnIcon.textContent = '🛑';
        if (shiftBtnMain) shiftBtnMain.textContent = 'Finalizar Turno';
        if (shiftBtnSub) shiftBtnSub.textContent = 'Pasa a descanso / fuera de servicio';
      } else {
        btnToggleShift.className = 'btn-action-mobile btn-shift-inactive';
        if (shiftBtnIcon) shiftBtnIcon.textContent = '🟢';
        if (shiftBtnMain) shiftBtnMain.textContent = 'Iniciar Turno';
        if (shiftBtnSub) shiftBtnSub.textContent = 'Ponte en servicio para recibir pedidos y repartir';
      }
    }

    if (driverAppMeta && activeLoggedDriver) {
      const base = COCINAS.find(c => c.id === activeLoggedDriver.kitchenId);
      const baseName = base ? base.name : 'Base Central';
      const shiftText = isActive ? 'Turno Activo' : 'Fuera de Turno';
      driverAppMeta.textContent = `${activeLoggedDriver.vehicle} • ${baseName} • ${shiftText}`;
    }
  }

  // =========================================================================
  // CONTROL 2: PRENDER / APAGAR UBICACIÓN GPS
  // =========================================================================
  function toggleGpsSharing() {
    if (isGpsSharingEnabled) {
      stopGpsSharing();
    } else {
      startGpsSharing();
    }
  }

  function startGpsSharing() {
    if (!navigator.geolocation) {
      showToast('⚠️ Tu móvil no soporta geolocalización GPS.');
      return;
    }

    if (toggleGpsBtn) {
      toggleGpsBtn.className = 'btn-action-mobile btn-gps-on';
    }
    if (toggleGpsIcon) toggleGpsIcon.textContent = '⏸️';
    if (toggleGpsText) toggleGpsText.textContent = 'Apagar Mi Ubicación';
    if (toggleGpsSubtext) toggleGpsSubtext.textContent = 'Pausar transmisión de coordenadas GPS';

    if (radarStatusDot) radarStatusDot.classList.add('active');
    if (locationBadgeStatus) {
      locationBadgeStatus.className = 'driver-pill pill-online';
      locationBadgeStatus.textContent = '🟢 GPS Activo';
    }

    if (locationTelemetry) locationTelemetry.style.display = 'grid';
    if (telemetryCp) telemetryCp.textContent = 'Buscando satélites GPS...';
    if (telemetryAccuracy) telemetryAccuracy.textContent = 'Calculando...';

    isGpsSharingEnabled = true;

    // Intentar mantener pantalla activa mientras el portal web esté abierto
    if (navigator.wakeLock && typeof navigator.wakeLock.request === 'function') {
      navigator.wakeLock.request('screen').then(lock => {
        driverWakeLock = lock;
      }).catch(() => {});
    }

    const gpsOptions = {
      enableHighAccuracy: true,
      maximumAge: 3000,
      timeout: 8000
    };

    if (driverGpsWatchId !== null) {
      navigator.geolocation.clearWatch(driverGpsWatchId);
      driverGpsWatchId = null;
    }

    driverGpsWatchId = navigator.geolocation.watchPosition(
      (pos) => {
        const now = Date.now();
        if (now - lastGpsSendTime >= 8000) {
          onGpsPositionReceived(
            pos.coords.latitude,
            pos.coords.longitude,
            pos.coords.accuracy,
            pos.coords.speed,
            pos.coords.heading
          );
        }
      },
      (err) => {
        let msg = 'Error obteniendo posición GPS';
        if (err.code === 1) msg = 'Permiso GPS denegado en tu navegador';
        else if (err.code === 2) msg = 'Señal GPS no disponible';
        else if (err.code === 3) msg = 'Tiempo de espera GPS agotado';
        console.warn('GPS signal warning:', msg);
      },
      gpsOptions
    );

    if (driverGpsInterval) clearInterval(driverGpsInterval);
    const requestImmediateGps = () => {
      if (!isGpsSharingEnabled || !navigator.geolocation) return;
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          onGpsPositionReceived(
            pos.coords.latitude,
            pos.coords.longitude,
            pos.coords.accuracy,
            pos.coords.speed,
            pos.coords.heading
          );
        },
        null,
        gpsOptions
      );
    };
    requestImmediateGps();
    driverGpsInterval = setInterval(requestImmediateGps, DRIVER_GPS_INTERVAL_MS);

    showToast('📡 GPS Activado: Enviando ubicación cada 10s a la central.');
  }

  function stopGpsSharing() {
    if (driverGpsWatchId !== null) {
      navigator.geolocation.clearWatch(driverGpsWatchId);
      driverGpsWatchId = null;
    }

    if (driverGpsInterval) {
      clearInterval(driverGpsInterval);
      driverGpsInterval = null;
    }

    if (driverWakeLock) {
      driverWakeLock.release().catch(() => {});
      driverWakeLock = null;
    }

    isGpsSharingEnabled = false;

    if (toggleGpsBtn) {
      toggleGpsBtn.className = 'btn-action-mobile btn-gps-off';
    }
    if (toggleGpsIcon) toggleGpsIcon.textContent = '📡';
    if (toggleGpsText) toggleGpsText.textContent = 'Prender Mi Ubicación';
    if (toggleGpsSubtext) toggleGpsSubtext.textContent = 'Transmitir GPS continuo en vivo';

    if (radarStatusDot) radarStatusDot.classList.remove('active');
    if (locationBadgeStatus) {
      locationBadgeStatus.className = 'driver-pill pill-offline';
      locationBadgeStatus.textContent = '🔒 Pausado';
    }

    if (locationTelemetry) locationTelemetry.style.display = 'none';

    if (activeLoggedDriver) {
      broadcastFleetEvent({
        type: 'GPS_PAUSED',
        driverId: activeLoggedDriver.id
      });
    }

    showToast('🔒 Ubicación GPS apagada.');
  }

  // =========================================================================
  // CONTROL 3: ACTUALIZAR UBICACIÓN (EN CASO SE CIERRE O SE BLOQUEE LA PANTALLA)
  // =========================================================================
  function forceRefreshDriverGps() {
    if (isForceRefreshing) return;
    if (!navigator.geolocation) {
      showToast('⚠️ Tu móvil no tiene soporte para geolocalización GPS.');
      return;
    }

    isForceRefreshing = true;

    if (btnRefreshIcon) btnRefreshIcon.classList.add('spinning');
    if (btnRefreshMain) btnRefreshMain.textContent = 'Leyendo Satélites GPS...';
    if (btnRefreshSub) btnRefreshSub.textContent = 'Conectando con la antena GPS del teléfono';

    const gpsOptions = {
      enableHighAccuracy: true,
      maximumAge: 0,
      timeout: 8000
    };

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        isForceRefreshing = false;
        if (btnRefreshIcon) btnRefreshIcon.classList.remove('spinning');
        if (btnRefreshMain) btnRefreshMain.textContent = 'Actualizar Ubicación Ahora';
        if (btnRefreshSub) btnRefreshSub.textContent = 'Fuerza lectura de satélites y reenvío';

        onGpsPositionReceived(
          pos.coords.latitude,
          pos.coords.longitude,
          pos.coords.accuracy,
          pos.coords.speed,
          pos.coords.heading
        );

        if (!isGpsSharingEnabled) {
          startGpsSharing();
        }

        renderDriverPortalOrder();
        showToast('📍 ¡Ubicación GPS actualizada y transmitida a la central!');
      },
      (err) => {
        isForceRefreshing = false;
        if (btnRefreshIcon) btnRefreshIcon.classList.remove('spinning');
        if (btnRefreshMain) btnRefreshMain.textContent = 'Actualizar Ubicación Ahora';
        if (btnRefreshSub) btnRefreshSub.textContent = 'Fuerza lectura de satélites y reenvío';

        let msg = 'No se pudo leer la posición GPS';
        if (err.code === 1) msg = '⚠️ Permiso GPS denegado en tu navegador.';
        else if (err.code === 2) msg = '⚠️ Sin señal GPS. Activa la ubicación en tu teléfono.';
        else if (err.code === 3) msg = '⚠️ Tiempo de espera agotado. Reintenta al aire libre.';
        showToast(msg);
      },
      gpsOptions
    );
  }

  function onGpsPositionReceived(lat, lon, accuracy, speed, heading) {
    if (!activeLoggedDriver) return;

    const now = Date.now();
    lastGpsSendTime = now;

    activeLoggedDriver.lat = lat;
    activeLoggedDriver.lon = lon;
    activeLoggedDriver.accuracy = accuracy;
    activeLoggedDriver.speed = (typeof speed === 'number' && !isNaN(speed) && speed > 0) ? Math.round(speed * 3.6) : 0;
    activeLoggedDriver.heading = heading || 0;
    activeLoggedDriver.lastUpdate = now;
    activeLoggedDriver.lastGpsTime = now;
    activeLoggedDriver.source = activeLoggedDriver.source || 'web_portal';
    saveDrivers();

    const insideCp = findCpContainingPoint(lat, lon);
    const cpData = insideCp ? cpDataIndex[insideCp] : null;
    const cpName = cpData ? `${insideCp} (${cpData.zona.split('(')[0].trim()})` : (insideCp ? `CP ${insideCp}` : 'Madrid');

    if (telemetryCp) telemetryCp.textContent = cpName;
    if (telemetryAccuracy) telemetryAccuracy.textContent = `± ${Math.round(accuracy)} m`;
    if (telemetrySpeed) telemetrySpeed.textContent = `${activeLoggedDriver.speed} km/h`;
    if (telemetryTimestamp) telemetryTimestamp.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

    // Actualizar marcador central en el mapa de despacho
    const mainMarker = driverMarkers[activeLoggedDriver.id];
    if (mainMarker) {
      mainMarker.setLatLng([lat, lon]);
    }

    broadcastFleetEvent({
      type: 'GPS_UPDATE',
      driverId: activeLoggedDriver.id,
      driver: activeLoggedDriver,
      lat: lat,
      lon: lon,
      accuracy: Math.round(accuracy),
      speed: activeLoggedDriver.speed,
      heading: activeLoggedDriver.heading,
      source: 'web_portal'
    });

    // Respaldo HTTP al puente Traccar para que la central sincronice aunque se cierre MQTT
    if (now - lastBridgePingTime >= 9000) {
      lastBridgePingTime = now;
      const qs = new URLSearchParams({
        id: activeLoggedDriver.id,
        name: activeLoggedDriver.name,
        vehicle: activeLoggedDriver.vehicle || 'Moto 🛵',
        kitchenId: activeLoggedDriver.kitchenId || 'norte',
        lat: lat.toFixed(6),
        lon: lon.toFixed(6),
        accuracy: String(Math.round(accuracy || 10)),
        speed: String(activeLoggedDriver.speed || 0),
        speedUnit: 'kmh',
        heading: String(Math.round(activeLoggedDriver.heading || 0)),
        source: 'web_portal'
      });
      fetch(`${TRACCAR_BRIDGE_URL}/?${qs.toString()}`, { method: 'GET', mode: 'cors' }).catch(() => {});
    }
  }

  function renderDriverPortalOrder() {
    if (!driverOrderPanel || !activeLoggedDriver) return;

    const order = activeLoggedDriver.currentOrder;

    if (!order) {
      driverOrderPanel.className = 'driver-card-mobile card-order empty';
      driverOrderPanel.innerHTML = `
        <div style="padding: 14px 10px; text-align: center;">
          <div style="font-size: 32px; margin-bottom: 4px;">🛵</div>
          <b style="font-size: 14px; color: #fff;">Sin pedidos asignados ahora</b>
          <p style="font-size: 11px; color: #94a3b8; margin: 4px 0 0 0; line-height: 1.4;">
            Estás conectado en la flota. En cuanto la central te asigne un pedido, aparecerá aquí con la ruta directa en Google Maps.
          </p>
        </div>
      `;
      return;
    }

    const base = COCINAS.find(c => c.id === activeLoggedDriver.kitchenId);
    const baseName = base ? base.name : 'Cocina Base';
    const destQuery = encodeURIComponent(`${order.address || ''}, ${order.cp} Madrid, España`);
    const mapsUrl = `https://www.google.com/maps/dir/?api=1&destination=${destQuery}`;

    driverOrderPanel.className = 'driver-card-mobile card-order';
    driverOrderPanel.innerHTML = `
      <div class="order-badge-title">
        <span>📦</span> Pedido Asignado en Curso
      </div>

      <div class="order-destination-box">
        <div class="order-destination-cp">
          <span>📮 CP ${order.cp}</span>
          <span style="font-size:12px; font-weight:600; color:#facc15;">• ${order.time || 'Reciente'}</span>
        </div>
        <div class="order-destination-address">
          📍 <b>Entrega:</b> ${order.address || 'Zona del código postal ' + order.cp}
        </div>
        <div style="font-size:11px; color:#94a3b8; margin-top:3px;">
          🍳 <b>Punto de recogida:</b> ${baseName}
        </div>
      </div>

      <div class="order-action-buttons">
        <a href="${mapsUrl}" target="_blank" class="btn-open-navigation" title="Abrir navegación GPS guiada">
          <span>🗺️</span> <b>Abrir Ruta en Google Maps / Waze</b>
        </a>
        <button id="btn-driver-delivered" class="btn-mark-delivered" title="Confirmar que el pedido ha sido entregado">
          <span>✅</span> <b>Marcar como ENTREGADO</b>
        </button>
      </div>
    `;

    const deliveredBtn = document.getElementById('btn-driver-delivered');
    if (deliveredBtn) {
      deliveredBtn.addEventListener('click', () => {
        completeDriverOrder();
      });
    }
  }

  function completeDriverOrder() {
    if (!activeLoggedDriver || !activeLoggedDriver.currentOrder) return;

    const completedCp = activeLoggedDriver.currentOrder.cp;
    activeLoggedDriver.status = 'disponible';
    activeLoggedDriver.currentOrder = null;

    saveDrivers();
    renderDriverMarkers();
    renderDriversDrawer(currentDriverFilter);
    updateDriverShiftUI(true);
    renderDriverPortalOrder();

    broadcastFleetEvent({
      type: 'ORDER_DELIVERED',
      driverId: activeLoggedDriver.id
    });

    showToast(`🎉 ¡Pedido en CP ${completedCp} entregado con éxito!`);
  }

  function initDriverMiniMap() {
    // Sin mapa en el módulo móvil del repartidor según requerimiento
  }

  function checkUrlForDriver() {
    const params = new URLSearchParams(window.location.search);
    const driverParam = params.get('repartidor') || params.get('driver') || params.get('nombre');

    if (driverParam) {
      const q = driverParam.toLowerCase().trim();
      let match = drivers.find(d => 
        d.id.toLowerCase() === q || 
        d.name.toLowerCase() === q ||
        d.name.toLowerCase().includes(q)
      );

      // Si se pasa un nombre en el enlace (ej: ?repartidor=Jeferson) y aún no está registrado
      if (!match && q !== '1' && q !== 'true') {
        const formattedName = driverParam.charAt(0).toUpperCase() + driverParam.slice(1);
        const kitchenParam = (params.get('cocina') || 'norte').toLowerCase();
        const baseKitchen = COCINAS.find(c => c.id === kitchenParam) || COCINAS[0];
        const vehicleParam = params.get('vehiculo') || 'Moto 🛵';

        const newDriver = {
          id: 'drv_' + q.replace(/[^a-z0-9]/g, '_') + '_' + Date.now().toString(36),
          name: formattedName,
          vehicle: vehicleParam,
          status: 'disponible',
          kitchenId: baseKitchen.id,
          lat: baseKitchen.lat + (Math.random() - 0.5) * 0.005,
          lon: baseKitchen.lon + (Math.random() - 0.5) * 0.005,
          phone: params.get('tel') || '',
          currentOrder: null,
          source: 'web_portal',
          createdAt: Date.now()
        };

        drivers.push(newDriver);
        saveDrivers();
        renderDriverMarkers();
        renderDriversDrawer(currentDriverFilter);

        broadcastFleetEvent({
          type: 'DRIVER_REGISTERED',
          driver: newDriver
        });

        match = newDriver;
      }

      if (match) {
        loginAsDriver(match.id, true);
        return;
      }

      const savedId = localStorage.getItem('madrid_logged_driver_id');
      const savedMatch = savedId ? drivers.find(d => d.id === savedId) : null;
      if (savedMatch) {
        loginAsDriver(savedMatch.id, true);
      } else {
        openDriverLoginModal();
      }
      return;
    }

    if (window.location.hash === '#repartidor' || window.location.hash === '#driver') {
      const savedId = localStorage.getItem('madrid_logged_driver_id');
      if (savedId) {
        const match = drivers.find(d => d.id === savedId);
        if (match) {
          loginAsDriver(match.id, false);
          return;
        }
      }
      openDriverLoginModal();
    }
  }

  // =========================================================================
  // GESTIÓN DEL PANEL DE DIRECCIONES Y CÓDIGOS POSTALES VECINOS
  // =========================================================================

  function updateStreetsDrawerData(cp) {
    const data = cpDataIndex[cp];
    if (!data) return;

    streetsDrawerTitle.textContent = `CP ${cp} • ${data.zona.split('(')[0].trim()}`;

    // 1. Cargar calles de este CP
    const streets = (window.MADRID_STREETS && window.MADRID_STREETS[cp]) || [
      `Avenida principal de ${data.municipio}`,
      `Plaza Mayor / Centro urbano`,
      `Paseo de la zona`,
      `Calle de la Iglesia`
    ];

    tabStreetsCount.textContent = streets.length;
    renderStreetsList(streets, cp);

    // 2. Cargar CPs vecinos
    const neighbors = cpNeighbors[cp] || [];
    tabNeighborsCount.textContent = neighbors.length;
    renderNeighborsList(neighbors, cp);

    // 3. Cargar ranking de las 3 cocinas
    const center = getCpCenter(cp);
    if (center) {
      const rankings = calculateKitchenRankings(center[0], center[1], cp);
      renderKitchensRankingDrawer(rankings, cp);
    }
  }

  function openStreetsDrawer(cp) {
    const active = cp || lockedCp || hoveredCp || '28001';
    updateStreetsDrawerData(active);
    streetsDrawer.classList.remove('collapsed');
    if (toggleStreetsNavBtn) toggleStreetsNavBtn.classList.add('active');
    activateTab('streets');
  }

  function closeStreetsDrawer() {
    streetsDrawer.classList.add('collapsed');
    if (toggleStreetsNavBtn) toggleStreetsNavBtn.classList.remove('active');
  }

  function toggleStreetsDrawer(cp) {
    if (streetsDrawer.classList.contains('collapsed')) {
      openStreetsDrawer(cp);
    } else {
      closeStreetsDrawer();
    }
  }

  function renderStreetsList(streets, cp) {
    streetsList.innerHTML = '';
    streetsFilterInput.value = '';

    streets.forEach(street => {
      const item = document.createElement('div');
      item.className = 'street-item';
      item.innerHTML = `
        <span>${street}</span>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
          <circle cx="11" cy="11" r="8"></circle>
          <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
        </svg>
      `;

      item.addEventListener('click', () => {
        // Al hacer clic en una calle, geocodificar o centrar con marcador
        geocodeAndFocusAddress(`${street}, Madrid, España`, cp);
      });

      streetsList.appendChild(item);
    });
  }

  streetsFilterInput.addEventListener('input', (e) => {
    const q = e.target.value.toLowerCase().trim();
    document.querySelectorAll('#streets-list .street-item').forEach(el => {
      const text = el.textContent.toLowerCase();
      el.style.display = text.includes(q) ? 'flex' : 'none';
    });
  });

  function renderNeighborsList(neighbors, currentCp) {
    neighborsList.innerHTML = '';

    if (neighbors.length === 0) {
      neighborsList.innerHTML = `<div style="padding:15px; font-size:12px; color:#94a3b8; text-align:center;">No se detectaron zonas limítrofes directas.</div>`;
      return;
    }

    neighbors.forEach(nCp => {
      const nData = cpDataIndex[nCp];
      if (!nData) return;

      const nStreets = (window.MADRID_STREETS && window.MADRID_STREETS[nCp]) || [];
      const sampleStreets = nStreets.slice(0, 3).join(', ') || nData.zona;

      const card = document.createElement('div');
      card.className = 'neighbor-card';
      card.innerHTML = `
        <div class="neighbor-card-header">
          <span class="neighbor-cp-badge">CP ${nCp}</span>
          <span class="neighbor-tag">Limítrofe</span>
        </div>
        <div class="neighbor-card-name">${nData.zona}</div>
        <div class="neighbor-streets-sample">🛣️ ${sampleStreets}</div>
      `;

      // Al pasar el ratón por la tarjeta del vecino, alumbrar tenuemente en el mapa
      card.addEventListener('mouseenter', () => {
        highlightNeighborTenue(nCp);
      });

      card.addEventListener('mouseleave', () => {
        clearTenueHighlights();
      });

      // Al hacer clic, cambiar a ese CP
      card.addEventListener('click', () => {
        selectAndFocusCp(nCp, true);
      });

      neighborsList.appendChild(card);
    });
  }

  function activateTab(tabName) {
    tabStreetsBtn.classList.toggle('active', tabName === 'streets');
    tabNeighborsBtn.classList.toggle('active', tabName === 'neighbors');
    if (tabCocinasBtn) tabCocinasBtn.classList.toggle('active', tabName === 'cocinas');

    tabStreetsContent.classList.toggle('active', tabName === 'streets');
    tabNeighborsContent.classList.toggle('active', tabName === 'neighbors');
    if (tabCocinasContent) tabCocinasContent.classList.toggle('active', tabName === 'cocinas');
  }

  tabStreetsBtn.addEventListener('click', () => activateTab('streets'));
  tabNeighborsBtn.addEventListener('click', () => activateTab('neighbors'));
  if (tabCocinasBtn) tabCocinasBtn.addEventListener('click', () => activateTab('cocinas'));
  closeStreetsBtn.addEventListener('click', () => streetsDrawer.classList.add('collapsed'));
  openStreetsBtn.addEventListener('click', () => {
    const active = lockedCp || hoveredCp;
    if (active) openStreetsDrawer(active);
    else showToast('Selecciona o posa el ratón sobre un código postal para ver sus calles.');
  });

  if (hudShowStreetsBtn) {
    hudShowStreetsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const active = lockedCp || hoveredCp;
      if (active) {
        toggleStreetsDrawer(active);
      } else {
        showToast('Selecciona o posa el ratón sobre un código postal para ver sus direcciones.');
      }
    });
  }

  // =========================================================================
  // BÚSQUEDA AVANZADA: CÓDIGO POSTAL + CALLES + DIRECCIÓN EXACTA
  // =========================================================================

  searchInput.addEventListener('input', (e) => {
    const query = e.target.value.trim();
    clearSearchBtn.classList.toggle('visible', query.length > 0);

    if (!query) {
      searchDropdown.classList.remove('open');
      searchDropdown.innerHTML = '';
      return;
    }

    if (activeSearchDebounce) clearTimeout(activeSearchDebounce);

    // Si comienza con dígitos, buscar inmediatamente en códigos postales
    if (/^\d+/.test(query)) {
      renderCpSearchResults(query);
    } else {
      // Buscar en calles locales y luego geocodificar en Nominatim
      renderAddressSearchResults(query);
    }
  });

  function getKitchenMatches(query) {
    const q = query.toLowerCase().trim();
    if (!q) return [];
    return COCINAS.filter(c => {
      return c.name.toLowerCase().includes(q) ||
             c.address.toLowerCase().includes(q) ||
             c.cp.includes(q) ||
             c.zona.toLowerCase().includes(q) ||
             c.municipio.toLowerCase().includes(q) ||
             'cocinas'.includes(q) ||
             q.includes('cocina') ||
             (q.includes('norte') && c.id === 'norte') ||
             (q.includes('fuencarral') && c.id === 'fuencarral') ||
             (q.includes('alcorcon') && c.id === 'alcorcon') ||
             (q.includes('sangenjo') && c.id === 'fuencarral') ||
             (q.includes('septiembre') && c.id === 'norte') ||
             (q.includes('setiembre') && c.id === 'norte') ||
             (q.includes('principes') && c.id === 'alcorcon');
    });
  }

  function formatKitchenSearchResults(kitchens) {
    if (!kitchens || kitchens.length === 0) return '';
    return `
      <div class="search-section-title" style="color:#f59e0b; display:flex; align-items:center; gap:6px;">
        <span>🍳</span> Nuestras Cocinas (${kitchens.length})
      </div>
      ${kitchens.map(k => `
        <div class="search-item" data-type="cocina" data-kitchen-id="${k.id}" style="border-left: 3px solid #f59e0b; background: rgba(245, 158, 11, 0.08);">
          <span class="search-item-cp">🍳 ${k.name}</span>
          <span class="search-item-info">${k.address} • CP ${k.cp}</span>
        </div>
      `).join('')}
    `;
  }

  function getDriverMatches(query) {
    const q = query.toLowerCase().trim();
    if (!q) return [];
    return drivers.filter(d => {
      return d.name.toLowerCase().includes(q) ||
             d.vehicle.toLowerCase().includes(q) ||
             d.status.toLowerCase().includes(q) ||
             'repartidores'.includes(q) ||
             q.includes('repartidor') ||
             q.includes('moto') ||
             q.includes('bici') ||
             q.includes('flota') ||
             (d.phone && d.phone.includes(q));
    });
  }

  function formatDriverSearchResults(driverMatches) {
    if (!driverMatches || driverMatches.length === 0) return '';
    return `
      <div class="search-section-title" style="color:#4ade80; display:flex; align-items:center; gap:6px;">
        <span>🛵</span> Repartidores (${driverMatches.length})
      </div>
      ${driverMatches.map(d => `
        <div class="search-item" data-type="driver" data-driver-id="${d.id}" style="border-left: 3px solid #22c55e; background: rgba(34, 197, 94, 0.08);">
          <div style="display:flex; justify-content:space-between; align-items:center; width:100%;">
            <span class="search-item-cp">🛵 ${d.name} (${d.vehicle})</span>
            <span class="driver-status-pill status-${d.status}">${getStatusLabel(d.status)}</span>
          </div>
        </div>
      `).join('')}
    `;
  }

  function renderCpSearchResults(query) {
    const kitchenMatches = getKitchenMatches(query);
    const driverMatches = getDriverMatches(query);

    const q = query.toLowerCase();
    const matches = Object.values(cpDataIndex).filter(item => {
      if (DEACTIVATED_CPS.has(item.cp)) return false;
      const shortCp = formatShortCp(item.cp);
      return item.cp.toLowerCase().includes(q) ||
             shortCp.toLowerCase() === q ||
             item.zona.toLowerCase().includes(q) ||
             (item.municipio && item.municipio.toLowerCase().includes(q));
    }).slice(0, 8);

    if (matches.length === 0 && kitchenMatches.length === 0 && driverMatches.length === 0) {
      searchDropdown.innerHTML = `<div style="padding: 10px; font-size: 12px; color: #94a3b8; text-align: center;">Sin resultados para "${query}"</div>`;
      searchDropdown.classList.add('open');
      return;
    }

    let html = '';
    if (kitchenMatches.length > 0) {
      html += formatKitchenSearchResults(kitchenMatches);
    }

    if (driverMatches.length > 0) {
      html += formatDriverSearchResults(driverMatches);
    }

    if (matches.length > 0) {
      html += `
        <div class="search-section-title">Códigos Postales (con Cocina Óptima)</div>
        ${matches.map(item => {
          const center = getCpCenter(item.cp);
          let kitchenText = '';
          if (center) {
            const rankings = calculateKitchenRankings(center[0], center[1], item.cp);
            const opt = rankings[0];
            if (opt.isAssigned) {
              kitchenText = `
                <div style="font-size:11px; color:#34d399; font-weight:700; display:flex; align-items:center; gap:5px; margin-top:2px;">
                  <span>⭐</span> Cocina Asignada: <b>${opt.name}</b> (${opt.kmText})
                </div>
              `;
            } else {
              kitchenText = `
                <div style="font-size:11px; color:#facc15; font-weight:600; display:flex; align-items:center; gap:5px; margin-top:2px;">
                  <span>🍳</span> Cocina más cercana: <b>${opt.name}</b> (${opt.kmText})
                </div>
              `;
            }
          }
          const shortCp = formatShortCp(item.cp);
          return `
            <div class="search-item" data-type="cp" data-cp="${item.cp}">
              <div style="display:flex; flex-direction:column; width:100%; gap:2px;">
                <div style="display:flex; justify-content:space-between; align-items:center;">
                  <span class="search-item-cp">📮 CP ${item.cp} <span style="color:#38bdf8; font-size:11px; font-weight:700;">(#${shortCp})</span></span>
                  <span class="search-item-info">${item.zona.split('(')[0].trim() || item.municipio}</span>
                </div>
                ${kitchenText}
              </div>
            </div>
          `;
        }).join('')}
      `;
    }

    searchDropdown.innerHTML = html;
    searchDropdown.classList.add('open');
  }

  function renderAddressSearchResults(query) {
    const kitchenMatches = getKitchenMatches(query);
    const driverMatches = getDriverMatches(query);

    // 1. Coincidencias rápidas en la base de datos de calles de Madrid
    const localStreetMatches = [];
    if (window.MADRID_STREETS) {
      for (const cp in window.MADRID_STREETS) {
        if (DEACTIVATED_CPS.has(cp) || !ACTIVE_DELIVERY_CPS.has(cp)) continue;
        const streets = window.MADRID_STREETS[cp];
        streets.forEach(st => {
          if (st.toLowerCase().includes(query.toLowerCase()) && localStreetMatches.length < 5) {
            localStreetMatches.push({
              name: st,
              cp: cp,
              zona: cpDataIndex[cp] ? cpDataIndex[cp].zona.split('(')[0].trim() : 'Madrid'
            });
          }
        });
      }
    }

    let html = '';
    if (kitchenMatches.length > 0) {
      html += formatKitchenSearchResults(kitchenMatches);
    }

    if (driverMatches.length > 0) {
      html += formatDriverSearchResults(driverMatches);
    }

    if (localStreetMatches.length > 0) {
      html += `<div class="search-section-title">Calles en Códigos Postales</div>`;
      html += localStreetMatches.map(m => `
        <div class="search-item" data-type="local-street" data-street="${m.name}" data-cp="${m.cp}">
          <span class="search-item-cp">🛣️ ${m.name}</span>
          <span class="search-item-info">CP ${m.cp} (${m.zona})</span>
        </div>
      `).join('');
    }

    searchDropdown.innerHTML = html || `<div style="padding: 10px; font-size: 12px; color: #94a3b8; text-align: center;">Buscando dirección...</div>`;
    searchDropdown.classList.add('open');

    // 2. Geocodificación online en Nominatim (con debounce de 350ms)
    activeSearchDebounce = setTimeout(() => {
      fetchOnlineAddress(query, localStreetMatches, kitchenMatches);
    }, 350);
  }

  function fetchOnlineAddress(query, existingMatches, kitchenMatches) {
    const encoded = encodeURIComponent(`${query}, Madrid, España`);
    // Delimitar vista a la Comunidad de Madrid
    const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encoded}&addressdetails=1&limit=4&viewbox=-4.2,40.8,-3.2,40.0&bounded=1`;

    fetch(url, { headers: { 'Accept': 'application/json' } })
      .then(res => res.json())
      .then(data => {
        let itemsHtml = '';

        if (kitchenMatches && kitchenMatches.length > 0) {
          itemsHtml += formatKitchenSearchResults(kitchenMatches);
        }

        if (existingMatches && existingMatches.length > 0) {
          itemsHtml += `<div class="search-section-title">Calles en Códigos Postales</div>`;
          itemsHtml += existingMatches.map(m => `
            <div class="search-item" data-type="local-street" data-street="${m.name}" data-cp="${m.cp}">
              <span class="search-item-cp">🛣️ ${m.name}</span>
              <span class="search-item-info">CP ${m.cp} (${m.zona})</span>
            </div>
          `).join('');
        }

        if (data && data.length > 0) {
          itemsHtml += `<div class="search-section-title">Direcciones Exactas Encontradas</div>`;
          itemsHtml += data.map(item => {
            const road = item.address.road || item.name || query;
            const num = item.address.house_number ? `, ${item.address.house_number}` : '';
            const pc = item.address.postcode || '';
            const district = item.address.city_district || item.address.suburb || item.address.city || 'Madrid';

            return `
              <div class="search-item" data-type="online-address" data-lat="${item.lat}" data-lon="${item.lon}" data-title="${road}${num}" data-postcode="${pc}">
                <span class="search-item-cp">📍 ${road}${num}</span>
                <span class="search-item-info">${pc ? 'CP ' + pc : ''} ${district}</span>
              </div>
            `;
          }).join('');
        }

        if (!itemsHtml) {
          itemsHtml = `<div style="padding: 10px; font-size: 12px; color: #94a3b8; text-align: center;">No se encontraron direcciones para "${query}"</div>`;
        }

        searchDropdown.innerHTML = itemsHtml;
      })
      .catch(() => {
        // Si falla la red, mantener los resultados locales
      });
  }

  searchDropdown.addEventListener('click', (e) => {
    const item = e.target.closest('.search-item');
    if (!item) return;

    const type = item.dataset.type;

    if (type === 'cocina') {
      const kid = item.dataset.kitchenId;
      selectCocina(kid);
    } else if (type === 'driver') {
      const did = item.dataset.driverId;
      locateDriver(did);
      if (driversDrawer) {
        driversDrawer.classList.remove('collapsed');
        renderDriversDrawer('all');
      }
    } else if (type === 'cp') {
      const cp = item.dataset.cp;
      selectAndFocusCp(cp, true);
      searchInput.value = cp;
    } else if (type === 'local-street') {
      const street = item.dataset.street;
      const cp = item.dataset.cp;
      selectAndFocusCp(cp, true);
      searchInput.value = street;
      geocodeAndFocusAddress(`${street}, Madrid, España`, cp);
    } else if (type === 'online-address') {
      const lat = parseFloat(item.dataset.lat);
      const lon = parseFloat(item.dataset.lon);
      const title = item.dataset.title;
      let pc = item.dataset.postcode;

      handleAddressFound(lat, lon, title, pc);
      searchInput.value = title;
    }

    searchDropdown.classList.remove('open');
    clearSearchBtn.classList.add('visible');
  });

  // Geocodificar una calle local y centrar
  function geocodeAndFocusAddress(addressQuery, targetCp) {
    const encoded = encodeURIComponent(addressQuery);
    const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encoded}&addressdetails=1&limit=1&viewbox=-4.2,40.8,-3.2,40.0&bounded=1`;

    fetch(url)
      .then(r => r.json())
      .then(res => {
        if (res && res.length > 0) {
          const lat = parseFloat(res[0].lat);
          const lon = parseFloat(res[0].lon);
          const pc = res[0].address.postcode || targetCp;
          handleAddressFound(lat, lon, addressQuery.split(',')[0], pc);
        } else {
          // Si no geocodifica, enfocar el código postal directamente
          selectAndFocusCp(targetCp, true);
        }
      })
      .catch(() => {
        selectAndFocusCp(targetCp, true);
      });
  }

  // Manejar dirección encontrada: colocar marcador, detectar frontera y alumbrar tenue
  function handleAddressFound(lat, lon, title, givenPostcode) {
    // 1. Determinar el código postal que contiene el punto
    let matchedCp = findCpContainingPoint(lat, lon);
    if (!matchedCp && givenPostcode && cpDataIndex[givenPostcode]) {
      matchedCp = givenPostcode;
    }

    if (!matchedCp) {
      matchedCp = '28001'; // Fallback
    }

    // 2. Seleccionar y resaltar el código postal principal
    selectAndFocusCp(matchedCp, false);

    // Calcular cocina optima desde el punto exacto de la dirección
    const optimal = updateOptimalKitchenDisplay(lat, lon, matchedCp, true);
    updateOptimalDriverDisplay(lat, lon, matchedCp);

    // 3. Comprobar proximidad a la frontera de otro código postal
    const frontierInfo = checkBoundaryProximity(lat, lon, matchedCp);

    // 4. Colocar el marcador en el mapa
    placeAddressMarker(lat, lon, title, matchedCp, frontierInfo, optimal);
    lastSearchedAddress = { name: title, lat, lon, cp: matchedCp };

    // 5. Centrar el mapa con zoom de calle
    map.flyTo([lat, lon], 16, { duration: 0.9 });

    // 6. Si está cerca o en la frontera con otro CP: ¡Alumbrar con algo tenue la zona frontera!
    if (frontierInfo.isFrontier && frontierInfo.closestNeighbor) {
      const neighborCp = frontierInfo.closestNeighbor;
      const nData = cpDataIndex[neighborCp];
      const nZoneName = nData ? nData.zona.split('(')[0].trim() : 'Zona limítrofe';

      highlightNeighborTenue(neighborCp);

      // Mostrar alerta en el HUD
      hudFrontierBanner.classList.add('visible');
      hudFrontierText.innerHTML = `⚠️ <b>Zona Fronteriza:</b> Esta dirección está a <b>${frontierInfo.distanceMeters} m</b> del límite con <b>CP ${neighborCp}</b> (${nZoneName}). <i>Zona limítrofe alumbrada en tenue.</i>`;

      showToast(`📍 Dirección en CP ${matchedCp}. ¡A ${frontierInfo.distanceMeters}m de la frontera con CP ${neighborCp}!`);
    } else {
      hudFrontierBanner.classList.remove('visible');
      showToast(`📍 Dirección ubicada en CP ${matchedCp} (${cpDataIndex[matchedCp] ? cpDataIndex[matchedCp].zona.split('(')[0] : 'Madrid'})`);
    }

    if (!streetsDrawer.classList.contains('collapsed')) {
      updateStreetsDrawerData(matchedCp);
    }
  }

  clearSearchBtn.addEventListener('click', () => {
    searchInput.value = '';
    searchDropdown.classList.remove('open');
    clearSearchBtn.classList.remove('visible');
    if (activeAddressMarker) {
      map.removeLayer(activeAddressMarker);
      activeAddressMarker = null;
    }
    clearOptimalRouteLine();
    clearTenueHighlights();
    searchInput.focus();
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest('.search-container')) {
      searchDropdown.classList.remove('open');
    }
  });

  // --- Selector de Alcance de Reparto Activo (90 CPs) ---
  function setScope(scope) {
    if (currentScope === scope) return;
    currentScope = scope;

    if (scopeAreaBtn) scopeAreaBtn.classList.toggle('active', scope === 'area');
    if (scopeNorteBtn) scopeNorteBtn.classList.toggle('active', scope === 'norte');
    if (scopeFuencarralBtn) scopeFuencarralBtn.classList.toggle('active', scope === 'fuencarral');
    if (scopeAlcorconBtn) scopeAlcorconBtn.classList.toggle('active', scope === 'alcorcon');
    if (scopeCapitalBtn) scopeCapitalBtn.classList.toggle('active', scope === 'capital');

    lockedCp = null;
    hoveredCp = null;
    clearOptimalRouteLine();
    streetsDrawer.classList.add('collapsed');
    if (activeAddressMarker) {
      map.removeLayer(activeAddressMarker);
      activeAddressMarker = null;
    }
    renderCurrentScope();
  }

  if (scopeAreaBtn) scopeAreaBtn.addEventListener('click', () => setScope('area'));
  if (scopeNorteBtn) scopeNorteBtn.addEventListener('click', () => setScope('norte'));
  if (scopeFuencarralBtn) scopeFuencarralBtn.addEventListener('click', () => setScope('fuencarral'));
  if (scopeAlcorconBtn) scopeAlcorconBtn.addEventListener('click', () => setScope('alcorcon'));
  if (scopeCapitalBtn) scopeCapitalBtn.addEventListener('click', () => setScope('capital'));

  // Manejadores para la leyenda flotante de cocinas
  const legendBtnFuencarral = document.getElementById('legend-btn-fuencarral');
  const legendBtnAlcorcon = document.getElementById('legend-btn-alcorcon');
  const legendBtnNorte = document.getElementById('legend-btn-norte');

  if (legendBtnFuencarral) {
    legendBtnFuencarral.addEventListener('click', () => setScope('fuencarral'));
  }
  if (legendBtnAlcorcon) {
    legendBtnAlcorcon.addEventListener('click', () => setScope('alcorcon'));
  }
  if (legendBtnNorte) {
    legendBtnNorte.addEventListener('click', () => setScope('norte'));
  }

  // --- Directorio Lateral (Sidebar Drawer) ---
  function populateSidebar(filterText = '') {
    sidebarList.innerHTML = '';
    const cps = Object.keys(cpDataIndex).sort();

    const filtered = cps.filter(cp => {
      if (!filterText) return true;
      const data = cpDataIndex[cp];
      const shortCp = formatShortCp(cp);
      return cp.includes(filterText) ||
             shortCp.includes(filterText) ||
             data.zona.toLowerCase().includes(filterText.toLowerCase()) ||
             data.municipio.toLowerCase().includes(filterText.toLowerCase());
    });

    sidebarCountBadge.textContent = filtered.length;

    filtered.forEach(cp => {
      const data = cpDataIndex[cp];
      const shortCp = formatShortCp(cp);
      const div = document.createElement('div');
      div.className = 'sidebar-item';
      div.id = `sidebar-item-${cp}`;
      div.dataset.cp = cp;
      div.innerHTML = `
        <span class="sidebar-item-cp" style="color: ${getCpColor(cp)}">${cp} <span class="sidebar-short-cp">(${shortCp})</span></span>
        <div class="sidebar-item-text">
          <span class="sidebar-item-zona">${data.zona.split('(')[0].trim() || data.municipio}</span>
          <span class="sidebar-item-mun">${data.municipio}</span>
        </div>
      `;

      div.addEventListener('mouseenter', () => {
        if (!lockedCp) onPolygonMouseOver(cp, { originalEvent: { pageX: 0, pageY: 0 } });
      });

      div.addEventListener('mouseleave', () => {
        if (!lockedCp) onPolygonMouseOut(cp, {});
      });

      div.addEventListener('click', () => {
        selectAndFocusCp(cp, true);
      });

      sidebarList.appendChild(div);
    });
  }

  function syncSidebarSelection(cp) {
    const prev = sidebarList.querySelector('.sidebar-item.active');
    if (prev) prev.classList.remove('active');

    if (cp) {
      const curr = document.getElementById(`sidebar-item-${cp}`);
      if (curr) {
        curr.classList.add('active');
        curr.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }
  }

  sidebarFilterInput.addEventListener('input', (e) => {
    populateSidebar(e.target.value.trim());
  });

  // =========================================================================
  // CONTROL DE APERTURA Y CIERRE DE VENTANAS (HUD, DIRECTORIO Y CALLES)
  // =========================================================================

  // 1. Ventana HUD de Código Postal en Grande
  function closeHud() {
    giantHud.classList.add('collapsed');
    reopenHudBtn.classList.add('visible');
    if (toggleHudBtn) toggleHudBtn.classList.remove('active');
  }

  function openHud() {
    giantHud.classList.remove('collapsed');
    reopenHudBtn.classList.remove('visible');
    if (toggleHudBtn) toggleHudBtn.classList.add('active');
  }

  function toggleHud() {
    if (giantHud.classList.contains('collapsed')) {
      openHud();
    } else {
      closeHud();
    }
  }

  if (closeHudBtn) {
    closeHudBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeHud();
    });
  }

  if (reopenHudBtn) {
    reopenHudBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openHud();
    });
  }

  if (toggleHudBtn) {
    toggleHudBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleHud();
    });
  }

  if (toggleCpLabelsBtn) {
    toggleCpLabelsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleCpLabels();
    });
  }

  // 2. Ventana / Directorio de Todos los Códigos Postales
  function closeSidebar() {
    sidebarDrawer.classList.add('collapsed');
    if (toggleSidebarBtn) toggleSidebarBtn.classList.remove('active');
  }

  function openSidebar() {
    sidebarDrawer.classList.remove('collapsed');
    if (toggleSidebarBtn) toggleSidebarBtn.classList.add('active');
  }

  function toggleSidebar() {
    if (sidebarDrawer.classList.contains('collapsed')) {
      openSidebar();
    } else {
      closeSidebar();
    }
  }

  toggleSidebarBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleSidebar();
  });

  if (closeSidebarBtn) {
    closeSidebarBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeSidebar();
    });
  }

  // 3. Ventana de Calles y CPs Vecinos
  function closeStreetsDrawer() {
    streetsDrawer.classList.add('collapsed');
    if (toggleStreetsNavBtn) toggleStreetsNavBtn.classList.remove('active');
  }

  closeStreetsBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    closeStreetsDrawer();
  });

  if (toggleStreetsNavBtn) {
    toggleStreetsNavBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (streetsDrawer.classList.contains('collapsed')) {
        const active = lockedCp || hoveredCp || '28001';
        openStreetsDrawer(active);
        toggleStreetsNavBtn.classList.add('active');
      } else {
        closeStreetsDrawer();
      }
    });
  }

  // 4. Menú Desplegable de Nuestras Cocinas (Acceso Directo)
  if (toggleCocinasBtn && cocinasDropdown) {
    toggleCocinasBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      cocinasDropdown.classList.toggle('open');
    });

    document.querySelectorAll('.cocina-option-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const cid = btn.dataset.id;
        selectCocina(cid);
        cocinasDropdown.classList.remove('open');
      });
    });

    document.querySelectorAll('.btn-view-kitchen-coverage').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const kid = btn.dataset.kitchen;
        highlightKitchenCoverage(kid);
        cocinasDropdown.classList.remove('open');
      });
    });

    document.addEventListener('click', (e) => {
      if (!e.target.closest('#toggle-cocinas-btn') && !e.target.closest('#cocinas-dropdown')) {
        cocinasDropdown.classList.remove('open');
      }
    });
  }

  // 4b. Menú "Más" (herramientas secundarias)
  const toggleMoreBtn = document.getElementById('toggle-more-btn');
  const moreMenu = document.getElementById('more-menu');
  if (toggleMoreBtn && moreMenu) {
    toggleMoreBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      moreMenu.classList.toggle('open');
      if (cocinasDropdown) cocinasDropdown.classList.remove('open');
    });

    // Fase de captura: se cierra al elegir una opción aunque su botón detenga la propagación
    moreMenu.addEventListener('click', (e) => {
      if (e.target.closest('.more-menu-item')) {
        moreMenu.classList.remove('open');
      }
    }, true);

    document.addEventListener('click', (e) => {
      if (!e.target.closest('#toggle-more-btn') && !e.target.closest('#more-menu')) {
        moreMenu.classList.remove('open');
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') moreMenu.classList.remove('open');
    });
  }

  // 5. Panel de Flota de Repartidores
  if (toggleDriversBtn && driversDrawer) {
    toggleDriversBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      driversDrawer.classList.toggle('collapsed');
      if (!driversDrawer.classList.contains('collapsed')) {
        renderDriversDrawer(currentDriverFilter);
      }
    });
  }

  if (closeDriversBtn && driversDrawer) {
    closeDriversBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      driversDrawer.classList.add('collapsed');
    });
  }

  const btnClearFleetLocations = document.getElementById('btn-clear-fleet-locations');
  if (btnClearFleetLocations) {
    btnClearFleetLocations.addEventListener('click', (e) => {
      e.stopPropagation();
      if (confirm('¿Deseas limpiar todas las ubicaciones y repartidores anteriores del mapa?')) {
        clearAllFleetLocations(true);
        broadcastFleetEvent({
          type: 'FLEET_RESET',
          source: 'traccar_client'
        });
      }
    });
  }

  // Filtros de estado de repartidores
  document.querySelectorAll('.driver-filter-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const filter = btn.dataset.filter;
      renderDriversDrawer(filter);
    });
  });

  // Formulario para añadir repartidores
  if (toggleAddDriverForm && addDriverForm) {
    toggleAddDriverForm.addEventListener('click', (e) => {
      e.stopPropagation();
      const isHidden = addDriverForm.style.display === 'none';
      addDriverForm.style.display = isHidden ? 'flex' : 'none';
      toggleAddDriverForm.querySelector('b').textContent = isHidden ? 'Cerrar Formulario' : 'Añadir Nuevo Repartidor';
    });

    addDriverForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = driverInputName.value.trim();
      if (!name) return;

      const vehicle = driverInputVehicle.value;
      const kitchenId = driverInputKitchen.value;
      const phone = driverInputPhone ? driverInputPhone.value.trim() : '';

      const base = COCINAS.find(c => c.id === kitchenId) || COCINAS[0];
      const jitterLat = (Math.random() - 0.5) * 0.008;
      const jitterLon = (Math.random() - 0.5) * 0.008;

      const newDriver = {
        id: 'd_' + Date.now(),
        name: name,
        vehicle: vehicle,
        status: 'disponible',
        kitchenId: kitchenId,
        lat: base.lat + jitterLat,
        lon: base.lon + jitterLon,
        phone: phone,
        currentOrder: null,
        source: 'web_portal',
        isCustom: true
      };

      drivers.push(newDriver);
      saveDrivers();
      renderDriverMarkers();
      renderDriversDrawer(currentDriverFilter);

      broadcastFleetEvent({
        type: 'DRIVER_REGISTERED',
        driver: newDriver
      });

      addDriverForm.reset();
      addDriverForm.style.display = 'none';
      toggleAddDriverForm.querySelector('b').textContent = 'Añadir Nuevo Repartidor';

      showToast(`✅ ${name} añadido a la flota con éxito`);
      locateDriver(newDriver.id);
    });
  }

  // --- Selector de Capa Base (Dark / Light / OSM / Satélite) ---
  layerPickerBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    layerPickerModal.classList.toggle('open');
  });

  document.querySelectorAll('.layer-option-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const layerKey = btn.dataset.layer;
      Object.keys(tileLayers).forEach(k => map.removeLayer(tileLayers[k]));
      tileLayers[layerKey].addTo(map);

      if (activeGeoJsonLayer) {
        activeGeoJsonLayer.bringToFront();
      }

      document.querySelectorAll('.layer-option-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      layerPickerModal.classList.remove('open');
    });
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest('#layer-picker-modal') && !e.target.closest('#layer-picker-btn')) {
      layerPickerModal.classList.remove('open');
    }
  });

  // Botón Copiar CP
  copyCpBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const active = lockedCp || hoveredCp;
    if (!active) {
      showToast('Selecciona o posa el ratón sobre un código postal para copiarlo');
      return;
    }
    navigator.clipboard.writeText(active).then(() => {
      showToast(`¡Código postal ${active} copiado al portapapeles!`);
    }).catch(() => {
      showToast(`CP: ${active}`);
    });
  });

  // Botón Zoom al CP
  zoomToCpBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const active = lockedCp || hoveredCp;
    if (active && cpLayerIndex[active]) {
      const group = L.featureGroup(cpLayerIndex[active]);
      map.fitBounds(group.getBounds(), { padding: [80, 80], maxZoom: 15 });
    }
  });

  // Centrar inicial
  document.getElementById('center-madrid-btn').addEventListener('click', () => {
    if (currentScope === 'capital') {
      map.flyTo(MADRID_CENTER, 12, { duration: 0.8 });
    } else {
      map.flyToBounds(activeGeoJsonLayer.getBounds(), { padding: [20, 20], duration: 0.8 });
    }
  });

  // --- Manejadores de Eventos del Portal del Repartidor ---
  if (btnDriverPortal) {
    btnDriverPortal.addEventListener('click', () => {
      const savedId = localStorage.getItem('madrid_logged_driver_id');
      if (savedId && drivers.some(d => d.id === savedId)) {
        loginAsDriver(savedId, false);
      } else {
        openDriverLoginModal();
      }
    });
  }

  if (closeDriverLoginModal) {
    closeDriverLoginModal.addEventListener('click', closeDriverLogin);
  }

  if (tabLoginModeBtn) {
    tabLoginModeBtn.addEventListener('click', () => switchDriverModalMode('login'));
  }

  if (tabRegisterModeBtn) {
    tabRegisterModeBtn.addEventListener('click', () => switchDriverModalMode('register'));
  }

  if (btnGotoRegisterView) {
    btnGotoRegisterView.addEventListener('click', () => switchDriverModalMode('register'));
  }

  if (driverRegisterView) {
    driverRegisterView.addEventListener('submit', (e) => {
      e.preventDefault();
      const nameInput = document.getElementById('reg-driver-name');
      const vehicleInput = document.getElementById('reg-driver-vehicle');
      const kitchenInput = document.getElementById('reg-driver-kitchen');
      const phoneInput = document.getElementById('reg-driver-phone');

      const name = nameInput ? nameInput.value.trim() : '';
      const vehicle = vehicleInput ? vehicleInput.value : 'Moto 🛵';
      const kitchenId = kitchenInput ? kitchenInput.value : 'norte';
      const phone = phoneInput ? phoneInput.value.trim() : '';

      if (!name) {
        showToast('⚠️ Por favor indica tu nombre completo');
        return;
      }

      const baseKitchen = COCINAS.find(c => c.id === kitchenId) || COCINAS[0];
      const newDriver = {
        id: 'drv_' + Date.now().toString(36) + Math.random().toString(36).substr(2, 4),
        name: name,
        vehicle: vehicle,
        status: 'disponible',
        kitchenId: kitchenId,
        lat: baseKitchen.lat + (Math.random() - 0.5) * 0.006,
        lon: baseKitchen.lon + (Math.random() - 0.5) * 0.006,
        phone: phone || '',
        currentOrder: null,
        source: 'web_portal',
        createdAt: Date.now()
      };

      drivers.push(newDriver);
      saveDrivers();
      renderDriverMarkers();
      renderDriversDrawer(currentDriverFilter);

      broadcastFleetEvent({
        type: 'DRIVER_REGISTERED',
        driver: newDriver
      });

      driverRegisterView.reset();
      loginAsDriver(newDriver.id, true);
      showToast(`🎉 ¡Registrado con éxito! Bienvenido a la flota, ${name.split(' ')[0]}.`);
    });
  }

  if (btnSubmitDriverLogin) {
    btnSubmitDriverLogin.addEventListener('click', () => {
      const selectedId = loginDriverSelect.value;
      const pin = loginDriverPin.value.trim();
      const remember = loginRememberMe.checked;

      if (!selectedId) {
        showToast('⚠️ Selecciona un repartidor o regístrate en "Nuevo Repartidor"');
        return;
      }

      if (pin && pin !== '1234') {
        showToast('⚠️ PIN incorrecto (Prueba con 1234)');
        return;
      }

      loginAsDriver(selectedId, remember);
    });
  }

  if (btnCopyDriverLink) {
    btnCopyDriverLink.addEventListener('click', () => {
      const selectedId = loginDriverSelect.value;
      const driver = drivers.find(d => d.id === selectedId);
      const slug = driver ? driver.name.split(' ')[0].toLowerCase() : selectedId;
      const fullUrl = `${window.location.origin}${window.location.pathname}?repartidor=${slug}`;

      navigator.clipboard.writeText(fullUrl).then(() => {
        showToast(`📋 ¡Enlace copiado! Envíalo a ${driver ? driver.name : 'tu repartidor'}`);
      }).catch(() => {
        showToast(`Enlace: ${fullUrl}`);
      });
    });
  }

  if (driverAppExitBtn) {
    driverAppExitBtn.addEventListener('click', () => {
      exitDriverPortal();
    });
  }

  // Control 1: Iniciar / Finalizar Turno
  if (btnToggleShift) {
    btnToggleShift.addEventListener('click', toggleDriverShift);
  }

  // Control 2: Prender / Apagar Ubicación GPS
  if (toggleGpsBtn) {
    toggleGpsBtn.addEventListener('click', toggleGpsSharing);
  }

  // Control 3: Actualizar Ubicación Ahora (Forzar GPS en caso se cierre o bloquee)
  if (btnForceRefreshGps) {
    btnForceRefreshGps.addEventListener('click', forceRefreshDriverGps);
  }

  // Auto-reconectar y refrescar GPS al desbloquear el teléfono o volver a la pestaña
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && activeLoggedDriver && driverPortalScreen && driverPortalScreen.style.display !== 'none') {
      if (isGpsSharingEnabled) {
        console.log('📱 Teléfono desbloqueado o pestaña visible: refrescando GPS...');
        if (navigator.wakeLock && typeof navigator.wakeLock.request === 'function') {
          navigator.wakeLock.request('screen').then(lock => { driverWakeLock = lock; }).catch(() => {});
        }
        forceRefreshDriverGps();
      }
    }
  });

  window.addEventListener('pageshow', () => {
    if (activeLoggedDriver && driverPortalScreen && driverPortalScreen.style.display !== 'none') {
      if (isGpsSharingEnabled) {
        forceRefreshDriverGps();
      }
    }
  });

  function showToast(text) {
    toastMsg.textContent = text;
    toastMsg.classList.add('show');
    setTimeout(() => {
      toastMsg.classList.remove('show');
    }, 3200);
  }

  // Iniciar carga y red en tiempo real
  initRealtimeSync();
  loadData();
  checkUrlForDriver();
}
