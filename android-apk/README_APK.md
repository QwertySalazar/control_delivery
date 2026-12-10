# 📱 APK Propia: Control Delivery Repartidor

Aplicación Android nativa enfocada en **identificar al repartidor** (nombre, vehículo y cocina base, o elegir de los activos) y **2 botones simples** con envío GPS obligatorio cada **10 segundos** en segundo plano (aunque la pantalla esté bloqueada o usando Google Maps / Waze):

1. **🟢 INICIAR TURNO Y ACTIVAR GPS** *(cambia a **🛑 FINALIZAR TURNO** cuando está activo)*
   - Inicia un `ForegroundService` con `PARTIAL_WAKE_LOCK` y solicita permisos de ubicación `"Permitir todo el tiempo"` + batería `"Sin restricciones"`.
   - Envía la ubicación exacta cada **10 segundos** a `https://traccar-bridge.onrender.com` incluso con el repartidor detenido.
2. **🔄 ACTUALIZAR UBICACIÓN AHORA**
   - Fuerza una lectura satelital inmediata y envía la coordenada en ese instante a la central.

---

## 📦 Cómo obtener el archivo `.apk` listo para instalar

### Opción 1: Automático en la Nube con GitHub Actions (Sin instalar nada en tu PC)
1. Sube estos cambios a tu repositorio en GitHub (`control_delivery`).
2. Entra en tu repositorio en GitHub → pestaña **Actions** → workflow **Build Control Delivery Repartidor APK**.
3. Al terminar (~2 minutos), descarga el archivo **`ControlDeliveryRepartidor-APK`** (dentro viene **`ControlDeliveryRepartidor.apk`**).
4. Envíalo por WhatsApp al repartidor e instálalo en Android (*"Permitir instalar aplicaciones de orígenes desconocidos"*).

### Opción 2: Localmente con Android Studio
1. Abre la carpeta `android-apk/` en **Android Studio**.
2. Menú **Build → Build Bundle(s) / APK(s) → Build APK(s)**.
3. El APK se generará en `android-apk/app/build/outputs/apk/debug/app-debug.apk`.
