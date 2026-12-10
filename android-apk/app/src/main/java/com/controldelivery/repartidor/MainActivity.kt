package com.controldelivery.repartidor

import android.Manifest
import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Color
import android.location.LocationManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.widget.EditText
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import com.google.android.gms.tasks.CancellationTokenSource
import com.google.android.material.button.MaterialButton
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {

    private lateinit var etDriverId: EditText
    private lateinit var tvShiftBadge: TextView
    private lateinit var btnToggleShift: MaterialButton
    private lateinit var btnForceRefresh: MaterialButton
    private lateinit var tvLastStatus: TextView
    private lateinit var tvTelemetryDetails: TextView
    private lateinit var btnBatterySettings: MaterialButton

    private val oneShotExecutor = Executors.newSingleThreadExecutor()
    private var pendingActionAfterPerms: (() -> Unit)? = null

    private val statusReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            refreshUi()
        }
    }

    private val foregroundPermLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { grants ->
        val fineOk = grants[Manifest.permission.ACCESS_FINE_LOCATION] == true ||
            hasFineLocationPermission()
        if (!fineOk) {
            Toast.makeText(this, "Debes permitir la ubicación GPS para activar el turno", Toast.LENGTH_LONG).show()
            return@registerForActivityResult
        }
        requestBackgroundLocationIfNeeded()
    }

    private val backgroundPermLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { _ ->
        pendingActionAfterPerms?.invoke()
        pendingActionAfterPerms = null
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        etDriverId = findViewById(R.id.etDriverId)
        tvShiftBadge = findViewById(R.id.tvShiftBadge)
        btnToggleShift = findViewById(R.id.btnToggleShift)
        btnForceRefresh = findViewById(R.id.btnForceRefresh)
        tvLastStatus = findViewById(R.id.tvLastStatus)
        tvTelemetryDetails = findViewById(R.id.tvTelemetryDetails)
        btnBatterySettings = findViewById(R.id.btnBatterySettings)

        etDriverId.setText(PrefsStore.getDriverId(this))

        btnToggleShift.setOnClickListener {
            if (PrefsStore.isShiftActive(this)) {
                stopShiftService()
            } else {
                val id = saveDriverIdFromInput() ?: return@setOnClickListener
                PrefsStore.setDriverId(this, id)
                ensureLocationPermissions {
                    promptBatteryOptimizationOnce()
                    startShiftService()
                }
            }
        }

        btnForceRefresh.setOnClickListener {
            val id = saveDriverIdFromInput() ?: return@setOnClickListener
            PrefsStore.setDriverId(this, id)
            ensureLocationPermissions {
                forceImmediateUpdate(id)
            }
        }

        btnBatterySettings.setOnClickListener {
            openBatteryOptimizationDialog()
        }

        refreshUi()
    }

    override fun onStart() {
        super.onStart()
        val filter = IntentFilter(PrefsStore.ACTION_STATUS_BROADCAST)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(statusReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("UnspecifiedRegisterReceiverFlag")
            registerReceiver(statusReceiver, filter)
        }
        refreshUi()
    }

    override fun onStop() {
        super.onStop()
        try {
            unregisterReceiver(statusReceiver)
        } catch (_: Exception) {
        }
    }

    private fun saveDriverIdFromInput(): String? {
        val raw = etDriverId.text.toString().trim()
        if (raw.isEmpty()) {
            Toast.makeText(this, "Escribe tu nombre o ID de repartidor primero", Toast.LENGTH_SHORT).show()
            etDriverId.requestFocus()
            return null
        }
        val normalized = PrefsStore.normalizeDriverId(raw)
        etDriverId.setText(normalized)
        return normalized
    }

    private fun hasFineLocationPermission(): Boolean {
        return ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.ACCESS_FINE_LOCATION
        ) == PackageManager.PERMISSION_GRANTED
    }

    private fun ensureLocationPermissions(onReady: () -> Unit) {
        val missing = mutableListOf<String>()
        if (!hasFineLocationPermission()) {
            missing.add(Manifest.permission.ACCESS_FINE_LOCATION)
            missing.add(Manifest.permission.ACCESS_COARSE_LOCATION)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            missing.add(Manifest.permission.POST_NOTIFICATIONS)
        }

        if (missing.isNotEmpty()) {
            pendingActionAfterPerms = onReady
            foregroundPermLauncher.launch(missing.toTypedArray())
            return
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_BACKGROUND_LOCATION) != PackageManager.PERMISSION_GRANTED
        ) {
            pendingActionAfterPerms = onReady
            requestBackgroundLocationIfNeeded()
            return
        }

        onReady()
    }

    private fun requestBackgroundLocationIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_BACKGROUND_LOCATION) != PackageManager.PERMISSION_GRANTED
        ) {
            AlertDialog.Builder(this)
                .setTitle("Permiso en segundo plano")
                .setMessage("Para seguir enviando tu ubicación cada 10 segundos con la pantalla bloqueada o usando Google Maps, elige \"Permitir todo el tiempo\".")
                .setPositiveButton("Configurar") { _, _ ->
                    backgroundPermLauncher.launch(Manifest.permission.ACCESS_BACKGROUND_LOCATION)
                }
                .setNegativeButton("Continuar") { _, _ ->
                    pendingActionAfterPerms?.invoke()
                    pendingActionAfterPerms = null
                }
                .show()
        } else {
            pendingActionAfterPerms?.invoke()
            pendingActionAfterPerms = null
        }
    }

    @SuppressLint("BatteryLife")
    private fun promptBatteryOptimizationOnce() {
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        if (!pm.isIgnoringBatteryOptimizations(packageName)) {
            openBatteryOptimizationDialog()
        }
    }

    @SuppressLint("BatteryLife")
    private fun openBatteryOptimizationDialog() {
        try {
            val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                data = Uri.parse("package:$packageName")
            }
            startActivity(intent)
        } catch (_: Exception) {
            Toast.makeText(this, "Abre Ajustes > Batería y selecciona 'Sin restricciones' para esta app", Toast.LENGTH_LONG).show()
        }
    }

    private fun startShiftService() {
        val intent = Intent(this, LocationForegroundService::class.java).apply {
            action = LocationForegroundService.ACTION_START
        }
        ContextCompat.startForegroundService(this, intent)
        PrefsStore.setShiftActive(this, true)
        refreshUi()
        Toast.makeText(this, "🟢 Turno iniciado: enviando GPS cada 10s", Toast.LENGTH_SHORT).show()
    }

    private fun stopShiftService() {
        val intent = Intent(this, LocationForegroundService::class.java).apply {
            action = LocationForegroundService.ACTION_STOP
        }
        startService(intent)
        PrefsStore.setShiftActive(this, false)
        refreshUi()
        Toast.makeText(this, "🛑 Turno finalizado", Toast.LENGTH_SHORT).show()
    }

    @SuppressLint("MissingPermission")
    private fun forceImmediateUpdate(driverId: String) {
        tvLastStatus.text = "⏳ Leyendo satélites GPS y enviando..."
        if (PrefsStore.isShiftActive(this)) {
            val intent = Intent(this, LocationForegroundService::class.java).apply {
                action = LocationForegroundService.ACTION_FORCE_PING
            }
            ContextCompat.startForegroundService(this, intent)
            return
        }

        // Si está fuera de turno, forzamos igualmente un envío puntual inmediato
        val fused = LocationServices.getFusedLocationProviderClient(this)
        fused.getCurrentLocation(Priority.PRIORITY_HIGH_ACCURACY, CancellationTokenSource().token)
            .addOnSuccessListener { loc ->
                val target = loc ?: readFallbackLocation()
                if (target != null) {
                    oneShotExecutor.execute {
                        LocationForegroundService.sendLocationHttp(this, driverId, target, forced = true)
                    }
                } else {
                    tvLastStatus.text = "⚠️ No se obtuvo señal GPS. Activa la ubicación del teléfono."
                }
            }
            .addOnFailureListener {
                val fallback = readFallbackLocation()
                if (fallback != null) {
                    oneShotExecutor.execute {
                        LocationForegroundService.sendLocationHttp(this, driverId, fallback, forced = true)
                    }
                } else {
                    tvLastStatus.text = "⚠️ Error leyendo GPS. Reintenta al aire libre."
                }
            }
    }

    @SuppressLint("MissingPermission")
    private fun readFallbackLocation(): android.location.Location? {
        return try {
            val lm = getSystemService(Context.LOCATION_SERVICE) as LocationManager
            lm.getLastKnownLocation(LocationManager.GPS_PROVIDER)
                ?: lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER)
        } catch (_: Exception) {
            null
        }
    }

    private fun refreshUi() {
        val active = PrefsStore.isShiftActive(this)
        etDriverId.isEnabled = !active

        if (active) {
            tvShiftBadge.text = "🟢 En Turno (10s)"
            tvShiftBadge.setTextColor(Color.parseColor("#4ADE80"))
            btnToggleShift.text = "🛑 FINALIZAR TURNO Y PAUSAR GPS"
            btnToggleShift.backgroundTintList = android.content.res.ColorStateList.valueOf(Color.parseColor("#EF4444"))
            btnToggleShift.setTextColor(Color.WHITE)
        } else {
            tvShiftBadge.text = "⚪ Fuera de Turno"
            tvShiftBadge.setTextColor(Color.parseColor("#CBD5E1"))
            btnToggleShift.text = "🟢 INICIAR TURNO Y ACTIVAR GPS\n(Envío automático cada 10 seg)"
            btnToggleShift.backgroundTintList = android.content.res.ColorStateList.valueOf(Color.parseColor("#22C55E"))
            btnToggleShift.setTextColor(Color.parseColor("#052E16"))
        }

        tvLastStatus.text = PrefsStore.getLastStatus(this)

        val lat = PrefsStore.getLastLat(this)
        val lon = PrefsStore.getLastLon(this)
        val acc = PrefsStore.getLastAcc(this)
        val speed = PrefsStore.getLastSpeed(this)
        val batt = PrefsStore.getLastBattery(this)
        val count = PrefsStore.getPingCount(this)

        val coordsTxt = if (lat != null && lon != null) "$lat, $lon" else "--"
        val accTxt = if (acc >= 0) "±${acc}m" else "--"
        val battTxt = if (batt >= 0) "${batt}%" else "--"
        tvTelemetryDetails.text =
            "Coordenadas: $coordsTxt\nPrecisión: $accTxt • Velocidad: $speed km/h • Batería: $battTxt\nEnvíos realizados: $count"
    }
}
