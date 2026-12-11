package com.controldelivery.repartidor

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationManager
import android.os.BatteryManager
import android.os.Build
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import com.google.android.gms.tasks.CancellationTokenSource
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

class LocationForegroundService : Service() {

    companion object {
        const val ACTION_START = "ACTION_START"
        const val ACTION_STOP = "ACTION_STOP"
        const val ACTION_FORCE_PING = "ACTION_FORCE_PING"

        private const val CHANNEL_ID = "control_delivery_gps_channel"
        private const val NOTIFICATION_ID = 1001

        fun sendLocationHttp(
            context: Context,
            driverId: String,
            driverName: String,
            vehicle: String,
            kitchenId: String,
            loc: Location,
            forced: Boolean
        ) {
            val speedKmh = if (loc.hasSpeed()) Math.round(loc.speed * 3.6f) else 0
            val accuracy = if (loc.hasAccuracy()) Math.round(loc.accuracy) else 10
            val bearing = if (loc.hasBearing()) Math.round(loc.bearing) else 0
            val batteryPct = readBatteryPercent(context)

            val query = buildString {
                append("id=").append(URLEncoder.encode(driverId, "UTF-8"))
                if (driverName.isNotBlank()) {
                    append("&name=").append(URLEncoder.encode(driverName, "UTF-8"))
                }
                if (vehicle.isNotBlank()) {
                    append("&vehicle=").append(URLEncoder.encode(vehicle, "UTF-8"))
                }
                if (kitchenId.isNotBlank()) {
                    append("&kitchenId=").append(URLEncoder.encode(kitchenId, "UTF-8"))
                }
                append("&lat=").append(String.format(Locale.US, "%.6f", loc.latitude))
                append("&lon=").append(String.format(Locale.US, "%.6f", loc.longitude))
                append("&speed=").append(speedKmh)
                append("&speedUnit=kmh")
                append("&accuracy=").append(accuracy)
                append("&bearing=").append(bearing)
                if (batteryPct != null) {
                    append("&batt=").append(batteryPct)
                }
                append("&forced=").append(forced)
                append("&source=apk_custom")
            }

            val timeStr = SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(Date())
            val prefix = if (forced) "🔄 Actualizado manual" else "🟢 Enviado auto (10s)"

            try {
                val url = URL("${PrefsStore.SERVER_URL}/?$query")
                val conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 12_000
                    readTimeout = 12_000
                }
                val code = conn.responseCode
                // La central responde con los pedidos asignados a este repartidor
                val responseBody = if (code in 200..299) {
                    try {
                        conn.inputStream.bufferedReader().use { it.readText() }
                    } catch (_: Exception) {
                        ""
                    }
                } else {
                    ""
                }
                conn.disconnect()

                if (responseBody.trimStart().startsWith("{")) {
                    try {
                        OrderSync.handlePingResponse(context, driverId, responseBody)
                    } catch (_: Exception) {
                    }
                }

                if (code in 200..299) {
                    PrefsStore.saveLastPing(
                        context = context,
                        statusMsg = "$prefix • $timeStr (OK)",
                        lat = loc.latitude,
                        lon = loc.longitude,
                        accuracy = accuracy,
                        speedKmh = speedKmh,
                        batteryPct = batteryPct,
                        incrementCount = true
                    )
                } else {
                    PrefsStore.saveLastPing(
                        context = context,
                        statusMsg = "⚠️ Servidor HTTP $code • $timeStr (pulsa Actualizar si persiste)",
                        lat = loc.latitude,
                        lon = loc.longitude,
                        accuracy = accuracy,
                        speedKmh = speedKmh,
                        batteryPct = batteryPct,
                        incrementCount = false
                    )
                }
            } catch (_: Exception) {
                PrefsStore.saveLastPing(
                    context = context,
                    statusMsg = "⚠️ Error de red (reintentando en 10s) • $timeStr",
                    lat = loc.latitude,
                    lon = loc.longitude,
                    accuracy = accuracy,
                    speedKmh = speedKmh,
                    batteryPct = batteryPct,
                    incrementCount = false
                )
            }

            context.sendBroadcast(Intent(PrefsStore.ACTION_STATUS_BROADCAST).setPackage(context.packageName))
        }

        private fun readBatteryPercent(context: Context): Int? {
            return try {
                val bm = context.getSystemService(Context.BATTERY_SERVICE) as BatteryManager
                val pct = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
                if (pct in 0..100) pct else null
            } catch (_: Exception) {
                null
            }
        }
    }

    private lateinit var fusedClient: FusedLocationProviderClient
    private var wakeLock: PowerManager.WakeLock? = null
    private var scheduler: ScheduledExecutorService? = null
    private val networkExecutor = Executors.newSingleThreadExecutor()

    @Volatile
    private var lastLocation: Location? = null

    @Volatile
    private var lastLocationAtMs: Long = 0L

    private val locationCallback = object : LocationCallback() {
        override fun onLocationResult(result: LocationResult) {
            val loc = result.lastLocation ?: return
            lastLocation = loc
            lastLocationAtMs = System.currentTimeMillis()
        }
    }

    override fun onCreate() {
        super.onCreate()
        fusedClient = LocationServices.getFusedLocationProviderClient(this)
        createNotificationChannel()
        OrderNotifier.ensureChannel(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopTrackingAndShutdown()
                return START_NOT_STICKY
            }
            ACTION_FORCE_PING -> {
                if (PrefsStore.getDriverId(this).isBlank()) {
                    stopSelf()
                    return START_NOT_STICKY
                }
                promoteToForeground()
                requestImmediateFixAndSend(forced = true)
                return START_STICKY
            }
            ACTION_START, null -> {
                if (PrefsStore.getDriverId(this).isBlank()) {
                    PrefsStore.setShiftActive(this, false)
                    stopSelf()
                    return START_NOT_STICKY
                }
                promoteToForeground()
                startTrackingLoop()
                return START_STICKY
            }
        }
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        cleanupResources()
        networkExecutor.shutdownNow()
        super.onDestroy()
    }

    private fun promoteToForeground() {
        val driverName = PrefsStore.getDriverName(this).ifBlank { "Repartidor" }
        val notification = buildNotification("🛵 $driverName • Enviando GPS cada 10s")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    @SuppressLint("MissingPermission")
    private fun startTrackingLoop() {
        PrefsStore.setShiftActive(this, true)
        acquireWakeLock()

        val request = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 5_000L)
            .setMinUpdateIntervalMillis(4_000L)
            .setMinUpdateDistanceMeters(0f)
            .setMaxUpdateDelayMillis(0L)
            .setWaitForAccurateLocation(false)
            .build()

        try {
            fusedClient.removeLocationUpdates(locationCallback)
            fusedClient.requestLocationUpdates(request, locationCallback, Looper.getMainLooper())
        } catch (_: Exception) {
        }

        // Temporizador estricto cada 10s para garantizar el envío obligatorio incluso detenido
        scheduler?.shutdownNow()
        scheduler = Executors.newSingleThreadScheduledExecutor().apply {
            scheduleAtFixedRate({
                val cached = lastLocation
                val ageMs = System.currentTimeMillis() - lastLocationAtMs
                if (cached != null && ageMs in 0L..9_000L) {
                    dispatchLocationPing(cached, forced = false)
                } else {
                    requestImmediateFixAndSend(forced = false)
                }
            }, 0L, PrefsStore.INTERVAL_MS, TimeUnit.MILLISECONDS)
        }

        sendBroadcast(Intent(PrefsStore.ACTION_STATUS_BROADCAST).setPackage(packageName))
    }

    @SuppressLint("MissingPermission")
    private fun requestImmediateFixAndSend(forced: Boolean) {
        val cts = CancellationTokenSource()
        try {
            fusedClient.getCurrentLocation(Priority.PRIORITY_HIGH_ACCURACY, cts.token)
                .addOnSuccessListener { fresh ->
                    val chosen = fresh ?: lastLocation ?: readSystemLastKnownLocation()
                    if (chosen != null) {
                        lastLocation = chosen
                        lastLocationAtMs = System.currentTimeMillis()
                        dispatchLocationPing(chosen, forced)
                    } else {
                        PrefsStore.saveLastPing(this, "⚠️ Sin señal GPS. Revisa que la Ubicación esté activada.")
                        sendBroadcast(Intent(PrefsStore.ACTION_STATUS_BROADCAST).setPackage(packageName))
                    }
                }
                .addOnFailureListener {
                    val fallback = lastLocation ?: readSystemLastKnownLocation()
                    if (fallback != null) {
                        dispatchLocationPing(fallback, forced)
                    } else {
                        PrefsStore.saveLastPing(this, "⚠️ Error leyendo GPS. Pulsa Actualizar al aire libre.")
                        sendBroadcast(Intent(PrefsStore.ACTION_STATUS_BROADCAST).setPackage(packageName))
                    }
                }
        } catch (_: Exception) {
            val fallback = lastLocation ?: readSystemLastKnownLocation()
            if (fallback != null) {
                dispatchLocationPing(fallback, forced)
            } else {
                PrefsStore.saveLastPing(this, "⚠️ Permiso o GPS desactivado en el teléfono.")
                sendBroadcast(Intent(PrefsStore.ACTION_STATUS_BROADCAST).setPackage(packageName))
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun readSystemLastKnownLocation(): Location? {
        return try {
            val lm = getSystemService(Context.LOCATION_SERVICE) as LocationManager
            val candidates = listOfNotNull(
                lm.getLastKnownLocation(LocationManager.GPS_PROVIDER),
                lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER),
                lm.getLastKnownLocation(LocationManager.PASSIVE_PROVIDER)
            )
            candidates.maxByOrNull { it.time }
        } catch (_: Exception) {
            null
        }
    }

    private fun dispatchLocationPing(loc: Location, forced: Boolean) {
        val driverId = PrefsStore.getDriverId(this)
        if (driverId.isBlank()) return
        val driverName = PrefsStore.getDriverName(this)
        val vehicle = PrefsStore.getDriverVehicle(this)
        val kitchenId = PrefsStore.getDriverKitchen(this)
        networkExecutor.execute {
            sendLocationHttp(
                context = applicationContext,
                driverId = driverId,
                driverName = driverName,
                vehicle = vehicle,
                kitchenId = kitchenId,
                loc = loc,
                forced = forced
            )
        }
    }

    private fun stopTrackingAndShutdown() {
        val driverId = PrefsStore.getDriverId(this)
        PrefsStore.setShiftActive(this, false)
        PrefsStore.saveLastPing(this, "🛑 Turno finalizado")

        if (driverId.isNotBlank()) {
            networkExecutor.execute {
                try {
                    val url = URL("${PrefsStore.SERVER_URL}/pause?id=${URLEncoder.encode(driverId, "UTF-8")}")
                    val conn = (url.openConnection() as HttpURLConnection).apply {
                        requestMethod = "GET"
                        connectTimeout = 5_000
                        readTimeout = 5_000
                    }
                    conn.responseCode
                    conn.disconnect()
                } catch (_: Exception) {
                }
            }
        }

        cleanupResources()
        sendBroadcast(Intent(PrefsStore.ACTION_STATUS_BROADCAST).setPackage(packageName))
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } else {
            @Suppress("DEPRECATION")
            stopForeground(true)
        }
        stopSelf()
    }

    private fun cleanupResources() {
        try {
            fusedClient.removeLocationUpdates(locationCallback)
        } catch (_: Exception) {
        }
        scheduler?.shutdownNow()
        scheduler = null
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        } catch (_: Exception) {
        }
        wakeLock = null
    }

    @SuppressLint("WakelockTimeout")
    private fun acquireWakeLock() {
        try {
            if (wakeLock == null) {
                val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ControlDelivery::GpsWakeLock")
            }
            if (wakeLock?.isHeld == false) {
                wakeLock?.acquire()
            }
        } catch (_: Exception) {
        }
    }

    private fun createNotificationChannel() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Seguimiento GPS Repartidor",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Mantiene activa la transmisión de ubicación cada 10 segundos"
        }
        nm.createNotificationChannel(channel)
    }

    private fun buildNotification(text: String): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("Control Delivery • GPS Activo")
            .setContentText(text)
            .setSmallIcon(R.drawable.ic_stat_gps)
            .setContentIntent(openIntent)
            .setOngoing(true)
            .build()
    }
}
