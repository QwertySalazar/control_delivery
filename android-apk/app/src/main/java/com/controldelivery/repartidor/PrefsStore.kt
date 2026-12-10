package com.controldelivery.repartidor

import android.content.Context
import java.text.Normalizer
import java.util.Locale

object PrefsStore {
    private const val PREFS_NAME = "control_delivery_gps_prefs"

    const val SERVER_URL = "https://traccar-bridge.onrender.com"
    const val INTERVAL_MS = 10_000L
    const val ACTION_STATUS_BROADCAST = "com.controldelivery.repartidor.STATUS_UPDATE"

    private const val KEY_DRIVER_ID = "driver_id"
    private const val KEY_DRIVER_NAME = "driver_name"
    private const val KEY_DRIVER_VEHICLE = "driver_vehicle"
    private const val KEY_DRIVER_KITCHEN = "driver_kitchen"
    private const val KEY_SHIFT_ACTIVE = "shift_active"
    private const val KEY_LAST_STATUS = "last_status"
    private const val KEY_LAST_LAT = "last_lat"
    private const val KEY_LAST_LON = "last_lon"
    private const val KEY_LAST_ACC = "last_acc"
    private const val KEY_LAST_SPEED = "last_speed"
    private const val KEY_LAST_BATT = "last_batt"
    private const val KEY_LAST_TIME = "last_time"
    private const val KEY_PING_COUNT = "ping_count"

    val VEHICLE_OPTIONS = listOf(
        "Moto 🛵",
        "Bici 🚴",
        "Coche 🚗",
        "Patinete 🛴"
    )

    val KITCHEN_OPTIONS = listOf(
        "norte" to "Cocina Norte",
        "fuencarral" to "Cocina Fuencarral",
        "alcorcon" to "Cocina Alcorcón"
    )

    private fun prefs(context: Context) =
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun normalizeDriverId(raw: String): String {
        val decomposed = Normalizer.normalize(raw.trim(), Normalizer.Form.NFD)
        val withoutAccents = decomposed.replace(Regex("\\p{InCombiningDiacriticalMarks}+"), "")
        return withoutAccents
            .lowercase(Locale.US)
            .replace(Regex("[^a-z0-9]+"), "_")
            .trim('_')
    }

    fun getDriverId(context: Context): String =
        prefs(context).getString(KEY_DRIVER_ID, "") ?: ""

    fun getDriverName(context: Context): String {
        val savedName = prefs(context).getString(KEY_DRIVER_NAME, "") ?: ""
        if (savedName.isNotBlank()) return savedName
        return getDriverId(context)
    }

    fun getDriverVehicle(context: Context): String =
        prefs(context).getString(KEY_DRIVER_VEHICLE, VEHICLE_OPTIONS[0]) ?: VEHICLE_OPTIONS[0]

    fun getDriverKitchen(context: Context): String =
        prefs(context).getString(KEY_DRIVER_KITCHEN, KITCHEN_OPTIONS[0].first) ?: KITCHEN_OPTIONS[0].first

    fun saveDriverProfile(
        context: Context,
        displayName: String,
        vehicle: String,
        kitchenId: String
    ): String {
        val cleanName = displayName.trim().replace(Regex("\\s+"), " ")
        val normalizedId = normalizeDriverId(cleanName)
        prefs(context).edit()
            .putString(KEY_DRIVER_ID, normalizedId)
            .putString(KEY_DRIVER_NAME, cleanName)
            .putString(KEY_DRIVER_VEHICLE, vehicle)
            .putString(KEY_DRIVER_KITCHEN, kitchenId)
            .apply()
        return normalizedId
    }

    fun setDriverId(context: Context, driverId: String) {
        val clean = driverId.trim()
        prefs(context).edit()
            .putString(KEY_DRIVER_ID, normalizeDriverId(clean))
            .putString(KEY_DRIVER_NAME, clean)
            .apply()
    }

    fun isShiftActive(context: Context): Boolean =
        prefs(context).getBoolean(KEY_SHIFT_ACTIVE, false)

    fun setShiftActive(context: Context, active: Boolean) {
        val editor = prefs(context).edit().putBoolean(KEY_SHIFT_ACTIVE, active)
        if (active) {
            editor.putInt(KEY_PING_COUNT, 0)
        }
        editor.apply()
    }

    fun saveLastPing(
        context: Context,
        statusMsg: String,
        lat: Double? = null,
        lon: Double? = null,
        accuracy: Int? = null,
        speedKmh: Int? = null,
        batteryPct: Int? = null,
        incrementCount: Boolean = false
    ) {
        val p = prefs(context)
        val editor = p.edit()
            .putString(KEY_LAST_STATUS, statusMsg)
            .putLong(KEY_LAST_TIME, System.currentTimeMillis())

        if (lat != null && lon != null) {
            editor.putString(KEY_LAST_LAT, String.format(java.util.Locale.US, "%.5f", lat))
            editor.putString(KEY_LAST_LON, String.format(java.util.Locale.US, "%.5f", lon))
        }
        if (accuracy != null) editor.putInt(KEY_LAST_ACC, accuracy)
        if (speedKmh != null) editor.putInt(KEY_LAST_SPEED, speedKmh)
        if (batteryPct != null) editor.putInt(KEY_LAST_BATT, batteryPct)
        if (incrementCount) {
            editor.putInt(KEY_PING_COUNT, p.getInt(KEY_PING_COUNT, 0) + 1)
        }
        editor.apply()
    }

    fun getLastStatus(context: Context): String =
        prefs(context).getString(KEY_LAST_STATUS, "Esperando inicio de turno...") ?: "Esperando inicio de turno..."

    fun getLastLat(context: Context): String? = prefs(context).getString(KEY_LAST_LAT, null)
    fun getLastLon(context: Context): String? = prefs(context).getString(KEY_LAST_LON, null)
    fun getLastAcc(context: Context): Int = prefs(context).getInt(KEY_LAST_ACC, -1)
    fun getLastSpeed(context: Context): Int = prefs(context).getInt(KEY_LAST_SPEED, 0)
    fun getLastBattery(context: Context): Int = prefs(context).getInt(KEY_LAST_BATT, -1)
    fun getPingCount(context: Context): Int = prefs(context).getInt(KEY_PING_COUNT, 0)
}
