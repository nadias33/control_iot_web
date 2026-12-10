# Plataforma Telemática IoT Integrada + Laboratorio CV 🚜📡🖐️

Aplicación web modular (**HTML5 · CSS3 · Bootstrap 5 · JavaScript ES6+**) con cuatro vistas integradas sin recarga de página:
**CONTROL | GESTOS CV | MONITOREO | ADMINISTRACIÓN**, conectada a **FastAPI (AWS EC2)**, **Amazon RDS (MySQL 8.0)** y **WebSocket Seguro (WSS)**.

Desarrollado por **Nadia Itzel Salvador · 2026**.

---

## 🌐 Enlaces del Proyecto

* **Aplicación Web Pública (GitHub Pages):** [https://nadias33.github.io/control_iot_web/](https://nadias33.github.io/control_iot_web/)
* **Documentación Swagger UI (AWS EC2 HTTPS TLS oficial):** [https://52-202-139-21.sslip.io/docs](https://52-202-139-21.sslip.io/docs)
* **Salud API + RDS (`/health`):** [https://52-202-139-21.sslip.io/health](https://52-202-139-21.sslip.io/health)
* **Canal WebSocket Seguro (WSS):** `wss://52-202-139-21.sslip.io/ws/vehiculos/{id_vehiculo}`
* **Repositorio:** [https://github.com/nadias33/control_iot_web](https://github.com/nadias33/control_iot_web)

---

## 🏗️ Arquitectura General y Flujo Integrado

```mermaid
flowchart LR
  UI["Frontend ES6+ (Control | Gestos CV | Monitoreo | Admin)"]
  CV["MediaPipe Hand Landmarker (Local WASM, 21 pts x 2 manos)"]
  CMD["GestureEngine (puro) + CvCommandController (250ms / 200ms STOP)"]
  API["FastAPI + RBAC (AWS EC2 HTTPS/WSS via Caddy TLS :443 -> :8000)"]
  RDS[("Amazon RDS MySQL: vehiculo_iot (21 SPs + 4.3)")]

  CV --> CMD
  CMD -- "Modo Real Armado (REST POST + Bearer/Guest)" --> API
  UI -- "REST HTTPS :443" --> API
  UI -- "WSS Único :443 (/ws/vehiculos/{id})" --> API
  API --> RDS
```

### Indicadores Independientes de Conectividad
1. **WSS:** estado real del WebSocket del navegador (`En línea` / `Conectando...` / `Desconectado`) con *backoff* exponencial acotado (`1.5 s` a `20 s`, máx. `8` intentos). *No acredita conexión física del ESP8266.*
2. **API:** salud del servidor FastAPI en AWS EC2 (`Disponible` / `No disponible` / `Comprobando`).
3. **RDS:** diagnóstico real reportado por `GET /health` desde MySQL (`Disponible` / `No disponible` / `Sin verificar`).

---

## 📁 Estructura del Proyecto Frontend

```text
control_iot_frontend/
├── index.html                        # SPA 4 vistas (Control, Gestos CV, Monitoreo, Admin) + Footer
├── favicon.svg                       # Icono vectorial del sistema
├── css/styles.css                    # Estilos responsivos + visor espejo CV + accesibilidad
├── js/
│   ├── config.js                     # URLs AWS, catálogo base, backoff WSS y parámetros CV fijados
│   ├── app.js                        # Orquestación SPA, sincronización de catálogo y navegación segura
│   ├── api/
│   │   ├── authStore.js              # Aislamiento JWT / sesión temporal de invitado / vehículo activo
│   │   └── client.js                 # Cliente Fetch HTTPS con timeout, auth headers y errores claros
│   ├── websocket/
│   │   └── wsManager.js              # WebSocket WSS con heartbeat PING/PONG y backoff exponencial
│   ├── cv/                           # Módulo puro/desacoplado de Visión por Computadora
│   │   ├── camera.js                 # WebRTC getUserMedia local (sin grabación ni envío de video)
│   │   ├── hand-tracker.js           # MediaPipe Tasks Vision HandLandmarker v0.10.14 (VIDEO, 2 manos)
│   │   ├── gesture-engine.js         # Geometría pura (0->9, ángulos, pinza 4-8, zona muerta, histéresis)
│   │   └── command-controller.js     # Máquina determinista de control seguro (250ms / 200ms STOP)
│   └── components/
│       ├── cvView.js                 # Interfaz segura de Gestos CV (trazabilidad separada, sliders, consola)
│       ├── joystick.js               # Dual Joystick 360° táctil
│       ├── buttons.js                # Botones de función y STOP de emergencia
│       ├── demoControl.js            # Ejecución y cancelación de DEMOs
│       ├── monitoringView.js         # Telemetría en vivo + historial persistido (RDS)
│       ├── adminView.js              # Exhibición Invitado | Mis Vehículos & Demos | Gestión Comercial
│       └── statusPanel.js            # Indicadores independientes WSS | API | RDS
└── tests/
    └── cv.test.mjs                   # Pruebas unitarias de geometría sintética y controlador seguro
```

---

## 🖐️ Tabla de Gestos CV y Umbrales Ajustables (`NO. 555-104`)

| Mano | Gesto / Regla geométrica | Umbral predeterminado | Comando RDS | Prioridad |
| :--- | :--- | :--- | :--- | :--- |
| **Ambas / Cualquiera** | Puño cerrado (0 dedos extendidos) o conflicto | Inmediato (0 ms) | `DETENER` | Máxima |
| **Izquierda** | Palma abierta en zona calibrada | Zona muerta `±14°` | `NEUTRO` (STOP tras estabilidad) | Normal |
| **Izquierda** | Palma elevada sobre centro calibrado | `ΔY ≤ -0.14` (histéresis `0.03`) | `AVANZAR` | Normal |
| **Izquierda** | Palma descendida o apuntando abajo | `ΔY ≥ +0.14` (histéresis `0.03`) | `RETROCEDER` | Normal |
| **Izquierda** | Palma abierta inclinada a la izquierda | `≤ -24°` (histéresis `5°`) | `GIRAR_IZQUIERDA` | Normal |
| **Izquierda** | Palma abierta inclinada a la derecha | `≥ +24°` (histéresis `5°`) | `GIRAR_DERECHA` | Normal |
| **Derecha** | Pinza pulgar (`4`) + índice (`8`) normalizada | `dist / palma ≤ 0.38` | `BAJAR_GARRA` | Normal |
| **Derecha** | Solo índice extendido | `pinza > 0.38` | `SUBIR_GARRA` | Normal |
| **Derecha** | 2 dedos (índice + medio) | Ángulo PIP `≥ 142°` | `CABINA_IZQUIERDA` | Normal |
| **Derecha** | 3 dedos (índice + medio + anular) | Ángulo PIP `≥ 142°` | `CABINA_DERECHA` | Normal |
| **Derecha** | 4 dedos (sin pulgar) | Ángulo PIP `≥ 142°` | `LUZ` | Normal |
| **Derecha** | Solo pulgar extendido | Pulgar IP `≥ 138°` | `SONIDO` | Normal |
| **Derecha** | Pulgar + meñique (Shaka) | Geometría extendida | `VELOCIDAD` | Normal |
| **Derecha** | Índice + meñique | Geometría extendida | `DEMO_AUTO` | Normal |

* **Confirmación temporal de estabilidad:** `250 ms` (ajustable `100–700 ms`).
* **Pérdida de manos o postura ambigua:** `200 ms` → envío automático de `DETENER` (ajustable `100–700 ms`).

---

## 🧪 Ejecución Local y Pruebas Unitarias

1. **Pruebas unitarias de geometría CV y seguridad (Node.js 18+):**
   ```powershell
   node --test tests/cv.test.mjs
   ```
2. **Servidor local en contexto seguro (`localhost` habilita cámara):**
   ```powershell
   python -m http.server 5500
   ```
   Abrir `http://localhost:5500`.
3. **Verificación externa de WSS (sin hardware) con Postman / wscat:**
   Conectar a `wss://52-202-139-21.sslip.io/ws/vehiculos/1` (o con `?token=<JWT>`) y enviar por pestaña `Gestos CV` cada gesto armado en modo real para verificar en el cliente externo los mensajes JSON `MOVIMIENTO_INDIVIDUAL` correlacionados en tiempo real.

---

## 🚀 Despliegue (GitHub Pages y Vercel)

* **GitHub Pages (actual):** cada *push* a `main` actualiza automáticamente `https://nadias33.github.io/control_iot_web/`.
* **Vercel (opcional):** importar el repositorio `control_iot_web`, seleccionar *Framework Preset: Other*, directorio raíz `.` y publicar sobre HTTPS (contexto seguro requerido por `getUserMedia`). Si el backend restringe orígenes CORS en el futuro, añadir el dominio de Vercel a `allow_origins` en FastAPI.

---

## 🔒 Lista de Verificación de Seguridad

* **Sin secretos en cliente:** cero claves AWS, RDS o contraseñas embebidas en el repositorio frontend.
* **Privacidad de cámara:** video 100% local en el navegador con MediaPipe WASM v`0.10.14`; no graba ni sube imágenes.
* **Sin `innerHTML` con datos remotos en CV:** actualización segura del DOM mediante `textContent`.
* **Control seguro por defecto:** inicia en `SIMULACIÓN LOCAL` y desarmado; bloquea `Envío Real` si `API` o `WSS` están fuera de línea; desarma y solicita `DETENER` ante cierre de cámara, cambio de pestaña, página oculta o caída de red; sin reproducción automática de comandos tras reconectar.
* **Sin falsa telemetría física:** el estado `WSS` y los eventos recibidos acreditan difusión del servidor, no movimiento mecánico sin *watchdog* del dispositivo físico.
