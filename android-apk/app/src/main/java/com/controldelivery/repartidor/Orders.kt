package com.controldelivery.repartidor

import android.annotation.SuppressLint
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/**
 * Pedido asignado desde la central, tal como lo guarda el móvil.
 * status: sent (llegó al móvil) | received (el repartidor pulsó "Recibido") | delivered
 * synced: la central ya conoce este estado (si no, se reintenta en el siguiente envío de GPS).
 */
data class LocalOrder(
    val id: String,
    val ref: String,
    val address: String,
    val note: String,
    val lat: Double?,
    val lon: Double?,
    val status: String,
    val createdAt: Long,
    val synced: Boolean
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id)
        put("ref", ref)
        put("address", address)
        put("note", note)
        put("lat", lat ?: JSONObject.NULL)
        put("lon", lon ?: JSONObject.NULL)
        put("status", status)
        put("createdAt", createdAt)
        put("synced", synced)
    }

    companion object {
        fun fromJson(o: JSONObject): LocalOrder = LocalOrder(
            id = o.optString("id", ""),
            ref = cleanJsonString(o, "ref"),
            address = cleanJsonString(o, "address"),
            note = cleanJsonString(o, "note"),
            lat = if (o.isNull("lat")) null else o.optDouble("lat").takeIf { !it.isNaN() },
            lon = if (o.isNull("lon")) null else o.optDouble("lon").takeIf { !it.isNaN() },
            status = o.optString("status", "sent"),
            createdAt = o.optLong("createdAt", System.currentTimeMillis()),
            synced = o.optBoolean("synced", false)
        )

        /** optString devuelve "null" para valores JSON null: se convierte a texto vacío. */
        private fun cleanJsonString(o: JSONObject, key: String): String =
            if (o.isNull(key)) "" else o.optString(key, "").trim()
    }
}

object OrderStore {
    private const val PREFS_NAME = "control_delivery_orders"
    private const val KEY_ORDERS = "orders_json"

    fun rank(status: String): Int = when (status) {
        "pending" -> 0
        "sent" -> 1
        "received" -> 2
        "delivered", "cancelled" -> 3
        else -> 0
    }

    private fun prefs(context: Context) =
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    @Synchronized
    fun getAll(context: Context): List<LocalOrder> {
        val raw = prefs(context).getString(KEY_ORDERS, "[]") ?: "[]"
        return try {
            val arr = JSONArray(raw)
            (0 until arr.length()).mapNotNull { i ->
                arr.optJSONObject(i)?.let { LocalOrder.fromJson(it) }?.takeIf { it.id.isNotBlank() }
            }.sortedBy { it.createdAt }
        } catch (_: Exception) {
            emptyList()
        }
    }

    @Synchronized
    fun get(context: Context, id: String): LocalOrder? = getAll(context).firstOrNull { it.id == id }

    @Synchronized
    fun upsert(context: Context, order: LocalOrder) {
        val list = getAll(context).filter { it.id != order.id } + order
        save(context, list)
    }

    @Synchronized
    fun remove(context: Context, id: String) {
        save(context, getAll(context).filter { it.id != id })
    }

    private fun save(context: Context, list: List<LocalOrder>) {
        val arr = JSONArray()
        list.forEach { arr.put(it.toJson()) }
        prefs(context).edit().putString(KEY_ORDERS, arr.toString()).commit()
    }

    fun notifyChanged(context: Context) {
        context.sendBroadcast(Intent(PrefsStore.ACTION_STATUS_BROADCAST).setPackage(context.packageName))
    }
}

object OrderNotifier {
    private const val CHANNEL_ID = "control_delivery_orders_channel"

    fun ensureChannel(context: Context) {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (nm.getNotificationChannel(CHANNEL_ID) != null) return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Pedidos asignados",
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "Avisos de pedidos nuevos que te asigna la central"
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 400, 200, 400, 200, 600)
            enableLights(true)
        }
        nm.createNotificationChannel(channel)
    }

    private fun notificationId(orderId: String): Int = 5000 + (orderId.hashCode() and 0x0FFFFFFF)

    fun navigationIntent(order: LocalOrder): Intent {
        val destination = if (order.lat != null && order.lon != null) {
            "${order.lat},${order.lon}"
        } else {
            order.address
        }
        val uri = Uri.parse(
            "https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=" +
                URLEncoder.encode(destination, "UTF-8")
        )
        return Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }

    private fun actionIntent(context: Context, order: LocalOrder, action: String): PendingIntent {
        val intent = Intent(context, OrderActionReceiver::class.java).apply {
            this.action = action
            putExtra(OrderActionReceiver.EXTRA_ORDER_ID, order.id)
        }
        return PendingIntent.getBroadcast(
            context,
            (order.id + action).hashCode(),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    fun describe(order: LocalOrder): String = buildString {
        if (order.ref.isNotBlank()) append("Pedido: ").append(order.ref).append('\n')
        append("Entregar en: ").append(order.address)
        if (order.note.isNotBlank()) append("\nNota: ").append(order.note)
    }

    @SuppressLint("MissingPermission")
    fun show(context: Context, order: LocalOrder) {
        ensureChannel(context)
        val nmc = NotificationManagerCompat.from(context)
        if (!nmc.areNotificationsEnabled()) return

        val openApp = PendingIntent.getActivity(
            context,
            notificationId(order.id),
            Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val navigate = PendingIntent.getActivity(
            context,
            (order.id + "nav").hashCode(),
            navigationIntent(order),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val title = if (order.status == "received") "📦 Pedido en curso" else "📦 Nuevo pedido asignado"
        val builder = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_order)
            .setContentTitle(title)
            .setContentText(order.address)
            .setStyle(NotificationCompat.BigTextStyle().bigText(describe(order)))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setOnlyAlertOnce(true)
            .setAutoCancel(false)
            .setContentIntent(openApp)

        if (OrderStore.rank(order.status) < OrderStore.rank("received")) {
            builder.addAction(0, "👍 Recibido", actionIntent(context, order, OrderActionReceiver.ACTION_RECEIVED))
        }
        builder.addAction(0, "🧭 Navegar", navigate)
        builder.addAction(0, "✅ Entregado", actionIntent(context, order, OrderActionReceiver.ACTION_DELIVERED))

        try {
            nmc.notify(notificationId(order.id), builder.build())
        } catch (_: SecurityException) {
        }
    }

    @SuppressLint("MissingPermission")
    fun showCancelled(context: Context, order: LocalOrder) {
        ensureChannel(context)
        val nmc = NotificationManagerCompat.from(context)
        if (!nmc.areNotificationsEnabled()) return
        val builder = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_order)
            .setContentTitle("❌ Pedido cancelado por la central")
            .setContentText(order.address)
            .setStyle(NotificationCompat.BigTextStyle().bigText(describe(order)))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setAutoCancel(true)
        try {
            nmc.notify(notificationId(order.id), builder.build())
        } catch (_: SecurityException) {
        }
    }

    fun cancel(context: Context, orderId: String) {
        NotificationManagerCompat.from(context).cancel(notificationId(orderId))
    }
}

object OrderSync {

    /**
     * Procesa la respuesta del servidor a un envío de GPS: avisa de pedidos nuevos,
     * quita los cancelados y reintenta las confirmaciones que no llegaron.
     * Se ejecuta en un hilo de red, nunca en el de la interfaz.
     */
    fun handlePingResponse(context: Context, driverId: String, body: String) {
        val json = try {
            JSONObject(body)
        } catch (_: Exception) {
            return
        }
        val serverOrders = json.optJSONArray("orders") ?: JSONArray()
        val cancelled = json.optJSONArray("cancelled") ?: JSONArray()
        val serverIds = mutableSetOf<String>()
        var changed = false

        for (i in 0 until serverOrders.length()) {
            val o = serverOrders.optJSONObject(i) ?: continue
            val incoming = LocalOrder.fromJson(o)
            if (incoming.id.isBlank()) continue
            serverIds.add(incoming.id)
            val serverStatus = o.optString("status", "pending")
            val local = OrderStore.get(context, incoming.id)

            if (local == null) {
                // Pedido nuevo: se guarda, se avisa y se confirma a la central que llegó al móvil
                val status = if (OrderStore.rank(serverStatus) > OrderStore.rank("sent")) serverStatus else "sent"
                val fresh = incoming.copy(status = status, synced = false)
                OrderStore.upsert(context, fresh)
                OrderNotifier.show(context, fresh)
                changed = true
                if (sendAck(driverId, fresh.id, fresh.status)) {
                    OrderStore.upsert(context, fresh.copy(synced = true))
                }
            } else if (OrderStore.rank(local.status) > OrderStore.rank(serverStatus)) {
                // El repartidor pulsó algo sin conexión: se reintenta
                if (sendAck(driverId, local.id, local.status)) {
                    if (local.status == "delivered") OrderStore.remove(context, local.id)
                    else OrderStore.upsert(context, local.copy(synced = true))
                    changed = true
                }
            } else if (OrderStore.rank(serverStatus) > OrderStore.rank(local.status)) {
                OrderStore.upsert(context, local.copy(status = serverStatus, synced = true))
                changed = true
            }
        }

        for (i in 0 until cancelled.length()) {
            val id = cancelled.optString(i, "")
            val local = OrderStore.get(context, id) ?: continue
            OrderStore.remove(context, id)
            if (local.status != "delivered") OrderNotifier.showCancelled(context, local)
            changed = true
        }

        // Entregados cuya confirmación la central ya no necesita (ya no aparecen como abiertos)
        OrderStore.getAll(context)
            .filter { it.status == "delivered" && it.id !in serverIds }
            .forEach {
                OrderStore.remove(context, it.id)
                changed = true
            }

        if (changed) OrderStore.notifyChanged(context)
    }

    /**
     * Avisa a la central del nuevo estado. Devuelve true si no hace falta reintentar:
     * OK, o el pedido ya no existe (404) o fue cancelado (409).
     */
    fun sendAck(driverId: String, orderId: String, status: String): Boolean {
        if (driverId.isBlank()) return false
        return try {
            val url = URL(
                "${PrefsStore.SERVER_URL}/api/orders/ack" +
                    "?id=" + URLEncoder.encode(orderId, "UTF-8") +
                    "&driverId=" + URLEncoder.encode(driverId, "UTF-8") +
                    "&status=" + URLEncoder.encode(status, "UTF-8")
            )
            val conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 8_000
                readTimeout = 8_000
            }
            val code = conn.responseCode
            conn.disconnect()
            code in 200..299 || code == 404 || code == 409
        } catch (_: Exception) {
            false
        }
    }

    /** El repartidor pulsa "Recibido" o "Entregado" (desde la notificación o la app). Hilo de fondo. */
    fun markStatus(context: Context, orderId: String, status: String) {
        val local = OrderStore.get(context, orderId) ?: return
        if (OrderStore.rank(status) < OrderStore.rank(local.status)) return
        val updated = local.copy(status = status, synced = false)
        OrderStore.upsert(context, updated)
        if (status == "delivered") OrderNotifier.cancel(context, orderId) else OrderNotifier.show(context, updated)
        OrderStore.notifyChanged(context)

        if (sendAck(PrefsStore.getDriverId(context), orderId, status)) {
            if (status == "delivered") OrderStore.remove(context, orderId)
            else OrderStore.upsert(context, updated.copy(synced = true))
            OrderStore.notifyChanged(context)
        }
    }
}

/** Botones "Recibido" y "Entregado" de la notificación. */
class OrderActionReceiver : BroadcastReceiver() {
    companion object {
        const val ACTION_RECEIVED = "com.controldelivery.repartidor.ORDER_RECEIVED"
        const val ACTION_DELIVERED = "com.controldelivery.repartidor.ORDER_DELIVERED"
        const val EXTRA_ORDER_ID = "order_id"
    }

    override fun onReceive(context: Context, intent: Intent) {
        val orderId = intent.getStringExtra(EXTRA_ORDER_ID) ?: return
        val status = when (intent.action) {
            ACTION_RECEIVED -> "received"
            ACTION_DELIVERED -> "delivered"
            else -> return
        }
        val appContext = context.applicationContext
        val pending = goAsync()
        Thread {
            try {
                OrderSync.markStatus(appContext, orderId, status)
            } finally {
                pending.finish()
            }
        }.start()
    }
}
