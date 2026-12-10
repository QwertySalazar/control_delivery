package com.controldelivery.repartidor

import android.content.Context

object PrefsStore {
    private const val PREFS_NAME = "control_delivery_gps_prefs"

    const val SERVER_URL = "https://traccar-bridge.onrender.com"
    const val INTERVAL_MS = 10_000L
    const val ACTION_STATUS_BROADCAST = "com.controldelivery.repartidor.STATUS_UPDATE"

    private const val KEY_DRIVER_ID = "driver_id"
    private const val KEY_SHIFT_ACTIVE = "shift_active"
    private const val KEY_LAST_STATUS = "last_status"
    private const val KEY_LAST_LAT = "last_lat"
    private const val KEY_LAST_LON = "last_lon"
    private const val KEY_LAST_ACC = "last_acc"
    private const val KEY_LAST_SPEED = "last_speed"
    private const val KEY_LAST_BATT = "last_batt"
    private const val KEY_LAST_TIME = "last_time"
    private const val KEY_PING_COUNT = "ping_count"

    private fun prefs(context: Context) =
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun normalizeDriverId(raw: String): String {
        return raw.trim().lowercase().replace(Regex("\\s+"), "_")
    }

    fun getDriverId(context: Context): String =
        prefs(context).getString(KEY_DRIVER_ID, "") ?: ""

    fun setDriverId(context: Context, driverId: String) {
        prefs(context).edit().putString(KEY_DRIVER_ID, normalizeDriverId(driverId)).apply()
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
