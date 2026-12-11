package com.controldelivery.repartidor

import android.Manifest
import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.location.LocationManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.text.Editable
import android.text.TextWatcher
import android.view.View
import android.view.ViewGroup
import android.widget.AdapterView
import android.widget.ArrayAdapter
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.location.LocationManagerCompat
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import com.google.android.gms.tasks.CancellationTokenSource
import com.google.android.material.button.MaterialButton
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {

    private lateinit var etDriverId: EditText
    private lateinit var spVehicle: Spinner
    private lateinit var spKitchen: Spinner
    private lateinit var btnPickExistingDriver: TextView
    private lateinit var tvNormalizedIdPreview: TextView
    private lateinit var tvShiftBadge: TextView
    private lateinit var btnToggleShift: MaterialButton
    private lateinit var btnForceRefresh: MaterialButton
    private lateinit var tvLastStatus: TextView
    private lateinit var tvTelemetryDetails: TextView
    private lateinit var btnBatterySettings: MaterialButton
    private lateinit var ordersContainer: LinearLayout
    private lateinit var tvOrdersEmpty: TextView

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
            pendingActionAfterPerms = null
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
        spVehicle = findViewById(R.id.spVehicle)
        spKitchen = findViewById(R.id.spKitchen)
        btnPickExistingDriver = findViewById(R.id.btnPickExistingDriver)
        tvNormalizedIdPreview = findViewById(R.id.tvNormalizedIdPreview)
        tvShiftBadge = findViewById(R.id.tvShiftBadge)
        btnToggleShift = findViewById(R.id.btnToggleShift)
        btnForceRefresh = findViewById(R.id.btnForceRefresh)
        tvLastStatus = findViewById(R.id.tvLastStatus)
        tvTelemetryDetails = findViewById(R.id.tvTelemetryDetails)
        btnBatterySettings = findViewById(R.id.btnBatterySettings)
        ordersContainer = findViewById(R.id.ordersContainer)
        tvOrdersEmpty = findViewById(R.id.tvOrdersEmpty)

        setupProfileSelectors()

        etDriverId.setText(PrefsStore.getDriverName(this))
        updateIdPreview(etDriverId.text.toString())

        etDriverId.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
            override fun afterTextChanged(s: Editable?) {
                updateIdPreview(s?.toString() ?: "")
            }
        })

        btnPickExistingDriver.setOnClickListener {
            if (PrefsStore.isShiftActive(this)) {
                Toast.makeText(this, "Finaliza el turno antes de cambiar de repartidor", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            fetchAndShowActiveDriversDialog()
        }

        btnToggleShift.setOnClickListener {
            if (PrefsStore.isShiftActive(this)) {
                stopShiftService()
            } else {
                val id = saveDriverProfileFromInputs() ?: return@setOnClickListener
                ensureLocationPermissions {
                    if (!ensureDeviceGpsEnabled()) return@ensureLocationPermissions
                    promptBatteryOptimizationOnce()
                    startShiftService(id)
                }
            }
        }

        btnForceRefresh.setOnClickListener {
            val id = saveDriverProfileFromInputs() ?: return@setOnClickListener
            ensureLocationPermissions {
                if (!ensureDeviceGpsEnabled()) return@ensureLocationPermissions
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

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        refreshUi()
    }

    override fun onStop() {
        super.onStop()
        try {
            unregisterReceiver(statusReceiver)
        } catch (_: Exception) {
        }
    }

    override fun onDestroy() {
        oneShotExecutor.shutdownNow()
        super.onDestroy()
    }

    private fun setupProfileSelectors() {
        val vehicleAdapter = createDarkSpinnerAdapter(PrefsStore.VEHICLE_OPTIONS)
        spVehicle.adapter = vehicleAdapter
        val savedVehicleIdx = PrefsStore.VEHICLE_OPTIONS.indexOf(PrefsStore.getDriverVehicle(this))
        if (savedVehicleIdx >= 0) spVehicle.setSelection(savedVehicleIdx)

        val kitchenLabels = PrefsStore.KITCHEN_OPTIONS.map { it.second }
        val kitchenAdapter = createDarkSpinnerAdapter(kitchenLabels)
        spKitchen.adapter = kitchenAdapter
        val savedKitchenIdx = PrefsStore.KITCHEN_OPTIONS.indexOfFirst { it.first == PrefsStore.getDriverKitchen(this) }
        if (savedKitchenIdx >= 0) spKitchen.setSelection(savedKitchenIdx)

        val saveListener = object : AdapterView.OnItemSelectedListener {
            override fun onItemSelected(parent: AdapterView<*>?, view: View?, position: Int, id: Long) {
                val rawName = etDriverId.text.toString().trim()
                if (rawName.isNotEmpty()) {
                    val selectedVehicle = PrefsStore.VEHICLE_OPTIONS.getOrElse(spVehicle.selectedItemPosition) { PrefsStore.VEHICLE_OPTIONS[0] }
                    val selectedKitchen = PrefsStore.KITCHEN_OPTIONS.getOrElse(spKitchen.selectedItemPosition) { PrefsStore.KITCHEN_OPTIONS[0] }.first
                    PrefsStore.saveDriverProfile(this@MainActivity, rawName, selectedVehicle, selectedKitchen)
                }
            }
            override fun onNothingSelected(parent: AdapterView<*>?) {}
        }
        spVehicle.onItemSelectedListener = saveListener
        spKitchen.onItemSelectedListener = saveListener
    }

    private fun createDarkSpinnerAdapter(items: List<String>): ArrayAdapter<String> {
        return object : ArrayAdapter<String>(this, android.R.layout.simple_spinner_item, items) {
            override fun getView(position: Int, convertView: View?, parent: ViewGroup): View {
                val view = super.getView(position, convertView, parent) as TextView
                view.setTextColor(Color.WHITE)
                view.textSize = 13f
                return view
            }

            override fun getDropDownView(position: Int, convertView: View?, parent: ViewGroup): View {
                val view = super.getDropDownView(position, convertView, parent) as TextView
                view.setTextColor(Color.WHITE)
                view.setBackgroundColor(Color.parseColor("#111A28"))
                view.setPadding(24, 20, 24, 20)
                view.textSize = 14f
                return view
            }
        }
    }

    private fun updateIdPreview(raw: String) {
        val slug = PrefsStore.normalizeDriverId(raw)
        tvNormalizedIdPreview.text = if (slug.isBlank()) {
            "Saldrás en el mapa general con el nombre que escribas aquí"
        } else {
            "Identificador en mapa general: $slug"
        }
    }

    private fun saveDriverProfileFromInputs(): String? {
        val raw = etDriverId.text.toString().trim()
        val slug = PrefsStore.normalizeDriverId(raw)
        if (raw.isEmpty() || slug.isEmpty()) {
            Toast.makeText(this, "Escribe tu nombre de repartidor para salir en el mapa", Toast.LENGTH_SHORT).show()
            etDriverId.requestFocus()
            return null
        }
        val selectedVehicle = PrefsStore.VEHICLE_OPTIONS.getOrElse(spVehicle.selectedItemPosition) { PrefsStore.VEHICLE_OPTIONS[0] }
        val selectedKitchen = PrefsStore.KITCHEN_OPTIONS.getOrElse(spKitchen.selectedItemPosition) { PrefsStore.KITCHEN_OPTIONS[0] }.first
        val savedId = PrefsStore.saveDriverProfile(this, raw, selectedVehicle, selectedKitchen)
        updateIdPreview(raw)
        return savedId
    }

    private fun fetchAndShowActiveDriversDialog() {
        Toast.makeText(this, "Consultando repartidores en el servidor...", Toast.LENGTH_SHORT).show()
        oneShotExecutor.execute {
            val items = mutableListOf<Triple<String, String, String>>()
            try {
                val url = URL("${PrefsStore.SERVER_URL}/api/drivers?t=${System.currentTimeMillis()}")
                val conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 8_000
                    readTimeout = 8_000
                }
                if (conn.responseCode in 200..299) {
                    val body = conn.inputStream.bufferedReader().use { it.readText() }
                    val json = JSONObject(body)
                    val arr = json.optJSONArray("drivers")
                    if (arr != null) {
                        for (i in 0 until arr.length()) {
                            val obj = arr.optJSONObject(i) ?: continue
                            val id = obj.optString("driverId", "").trim()
                            val name = obj.optString("driverName", "").ifBlank { id }
                            val vehicle = obj.optString("vehicle", "")
                            val kitchen = obj.optString("kitchenId", "")
                            if (id.isNotBlank()) {
                                items.add(Triple(name, vehicle, kitchen))
                            }
                        }
                    }
                }
                conn.disconnect()
            } catch (_: Exception) {
            }

            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                if (items.isEmpty()) {
                    AlertDialog.Builder(this)
                        .setTitle("Sin repartidores previos")
                        .setMessage("Aún no hay repartidores activos en el servidor. Escribe tu nombre arriba (ej: Jeferson) y pulsa Iniciar Turno para aparecer en el mapa.")
                        .setPositiveButton("Entendido", null)
                        .show()
                    return@runOnUiThread
                }

                val labels = items.map { (name, vehicle, _) ->
                    if (vehicle.isNotBlank()) "$name ($vehicle)" else name
                }.toTypedArray()

                AlertDialog.Builder(this)
                    .setTitle("Elige tu perfil de repartidor")
                    .setItems(labels) { _, which ->
                        val chosen = items[which]
                        etDriverId.setText(chosen.first)
                        val vIdx = PrefsStore.VEHICLE_OPTIONS.indexOf(chosen.second)
                        if (vIdx >= 0) spVehicle.setSelection(vIdx)
                        val kIdx = PrefsStore.KITCHEN_OPTIONS.indexOfFirst { it.first == chosen.third }
                        if (kIdx >= 0) spKitchen.setSelection(kIdx)
                        saveDriverProfileFromInputs()
                    }
                    .setNegativeButton("Cancelar", null)
                    .show()
            }
        }
    }

    private fun hasFineLocationPermission(): Boolean {
        return ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.ACCESS_FINE_LOCATION
        ) == PackageManager.PERMISSION_GRANTED
    }

    private fun ensureDeviceGpsEnabled(): Boolean {
        val lm = getSystemService(Context.LOCATION_SERVICE) as LocationManager
        if (LocationManagerCompat.isLocationEnabled(lm)) {
            return true
        }
        AlertDialog.Builder(this)
            .setTitle("GPS del teléfono desactivado")
            .setMessage("Activa la Ubicación (GPS) del teléfono para poder enviarla al mapa general.")
            .setPositiveButton("Activar GPS") { _, _ ->
                try {
                    startActivity(Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS))
                } catch (_: Exception) {
                }
            }
            .setNegativeButton("Cancelar", null)
            .show()
        return false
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

    private fun startShiftService(driverId: String) {
        val intent = Intent(this, LocationForegroundService::class.java).apply {
            action = LocationForegroundService.ACTION_START
        }
        ContextCompat.startForegroundService(this, intent)
        PrefsStore.setShiftActive(this, true)
        refreshUi()
        Toast.makeText(this, "🟢 Turno iniciado ($driverId): enviando GPS cada 10s", Toast.LENGTH_SHORT).show()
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
        tvLastStatus.setTextColor(Color.parseColor("#38BDF8"))
        tvLastStatus.text = "⏳ Leyendo satélites GPS y forzando envío..."
        if (PrefsStore.isShiftActive(this)) {
            val intent = Intent(this, LocationForegroundService::class.java).apply {
                action = LocationForegroundService.ACTION_FORCE_PING
            }
            ContextCompat.startForegroundService(this, intent)
            Toast.makeText(this, "🔄 Forzando actualización de ubicación...", Toast.LENGTH_SHORT).show()
            return
        }

        val appCtx = applicationContext
        val driverName = PrefsStore.getDriverName(appCtx)
        val vehicle = PrefsStore.getDriverVehicle(appCtx)
        val kitchenId = PrefsStore.getDriverKitchen(appCtx)

        val fused = LocationServices.getFusedLocationProviderClient(this)
        fused.getCurrentLocation(Priority.PRIORITY_HIGH_ACCURACY, CancellationTokenSource().token)
            .addOnSuccessListener { loc ->
                val target = loc ?: readFallbackLocation()
                if (target != null) {
                    oneShotExecutor.execute {
                        LocationForegroundService.sendLocationHttp(
                            context = appCtx,
                            driverId = driverId,
                            driverName = driverName,
                            vehicle = vehicle,
                            kitchenId = kitchenId,
                            loc = target,
                            forced = true
                        )
                    }
                } else {
                    PrefsStore.saveLastPing(appCtx, "⚠️ No se obtuvo señal GPS. Sal al aire libre o activa el GPS.")
                    refreshUi()
                }
            }
            .addOnFailureListener {
                val fallback = readFallbackLocation()
                if (fallback != null) {
                    oneShotExecutor.execute {
                        LocationForegroundService.sendLocationHttp(
                            context = appCtx,
                            driverId = driverId,
                            driverName = driverName,
                            vehicle = vehicle,
                            kitchenId = kitchenId,
                            loc = fallback,
                            forced = true
                        )
                    }
                } else {
                    PrefsStore.saveLastPing(appCtx, "⚠️ Error leyendo GPS. Reintenta al aire libre.")
                    refreshUi()
                }
            }
    }

    @SuppressLint("MissingPermission")
    private fun readFallbackLocation(): android.location.Location? {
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

    private fun refreshUi() {
        val active = PrefsStore.isShiftActive(this)
        etDriverId.isEnabled = !active
        spVehicle.isEnabled = !active
        spKitchen.isEnabled = !active
        btnPickExistingDriver.isEnabled = !active
        btnPickExistingDriver.alpha = if (active) 0.45f else 1.0f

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

        val statusMsg = PrefsStore.getLastStatus(this)
        tvLastStatus.text = statusMsg
        tvLastStatus.setTextColor(
            when {
                statusMsg.startsWith("⚠️") -> Color.parseColor("#FACC15")
                statusMsg.startsWith("🛑") -> Color.parseColor("#CBD5E1")
                statusMsg.startsWith("🟢") || statusMsg.startsWith("🔄") -> Color.parseColor("#4ADE80")
                else -> Color.parseColor("#38BDF8")
            }
        )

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

        renderOrders()
    }

    // =====================================================================
    // PEDIDOS ASIGNADOS
    // =====================================================================

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    private fun renderOrders() {
        val orders = OrderStore.getAll(this)
        ordersContainer.removeAllViews()
        tvOrdersEmpty.visibility = if (orders.isEmpty()) View.VISIBLE else View.GONE
        orders.forEach { ordersContainer.addView(buildOrderView(it)) }
    }

    private fun buildOrderView(order: LocalOrder): View {
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(12), dp(12), dp(12), dp(12))
            background = GradientDrawable().apply {
                cornerRadius = dp(12).toFloat()
                setColor(Color.parseColor("#0F172A"))
                setStroke(dp(1), Color.parseColor(if (order.status == "received") "#22C55E" else "#F59E0B"))
            }
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(10) }
        }

        val statusLabel = when {
            order.status == "delivered" -> "✅ Entregado • enviando a la central..."
            order.status == "received" && !order.synced -> "👍 Recibido • enviando a la central..."
            order.status == "received" -> "👍 Recibido"
            else -> "🔔 Nuevo • pulsa Recibido"
        }
        box.addView(TextView(this).apply {
            text = (if (order.ref.isNotBlank()) "📦 ${order.ref}" else "📦 Pedido") + "   ·   " + statusLabel
            setTextColor(Color.parseColor(if (order.status == "received") "#4ADE80" else "#FACC15"))
            textSize = 12f
            setTypeface(typeface, android.graphics.Typeface.BOLD)
        })
        box.addView(TextView(this).apply {
            text = "📍 ${order.address}"
            setTextColor(Color.WHITE)
            textSize = 16f
            setTypeface(typeface, android.graphics.Typeface.BOLD)
            setPadding(0, dp(6), 0, 0)
        })
        if (order.note.isNotBlank()) {
            box.addView(TextView(this).apply {
                text = "📝 ${order.note}"
                setTextColor(Color.parseColor("#FDE68A"))
                textSize = 14f
                setPadding(0, dp(4), 0, 0)
            })
        }

        if (order.status != "delivered") {
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                setPadding(0, dp(10), 0, 0)
            }
            row.addView(orderButton("🧭 Navegar", "#0284C7", Color.WHITE) {
                try {
                    startActivity(OrderNotifier.navigationIntent(order))
                } catch (_: Exception) {
                    Toast.makeText(this, "No se encontró Google Maps en el teléfono", Toast.LENGTH_SHORT).show()
                }
            })
            if (OrderStore.rank(order.status) < OrderStore.rank("received")) {
                row.addView(orderButton("👍 Recibido", "#334155", Color.WHITE) {
                    updateOrderStatus(order.id, "received")
                })
            }
            row.addView(orderButton("✅ Entregado", "#22C55E", Color.parseColor("#052E16")) {
                AlertDialog.Builder(this)
                    .setTitle("¿Pedido entregado?")
                    .setMessage(order.address)
                    .setPositiveButton("Sí, entregado") { _, _ -> updateOrderStatus(order.id, "delivered") }
                    .setNegativeButton("Cancelar", null)
                    .show()
            })
            box.addView(row)
        }
        return box
    }

    private fun orderButton(label: String, bg: String, fg: Int, onClick: () -> Unit): MaterialButton {
        return MaterialButton(this).apply {
            text = label
            isAllCaps = false
            textSize = 12f
            setTextColor(fg)
            backgroundTintList = android.content.res.ColorStateList.valueOf(Color.parseColor(bg))
            cornerRadius = dp(10)
            insetTop = 0
            insetBottom = 0
            minHeight = dp(44)
            setPadding(dp(4), 0, dp(4), 0)
            layoutParams = LinearLayout.LayoutParams(0, dp(44), 1f).apply {
                marginEnd = dp(6)
            }
            setOnClickListener { onClick() }
        }
    }

    private fun updateOrderStatus(orderId: String, status: String) {
        val appCtx = applicationContext
        oneShotExecutor.execute {
            OrderSync.markStatus(appCtx, orderId, status)
        }
    }
}
