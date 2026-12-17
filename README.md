<div align="center">

<img src="icon.png" alt="Markdown Toggle" width="128" />

# Markdown Toggle · Vista / Edición

**Abre cualquier `.md` como una página bonita, edítalo en la misma pestaña y conviértelo en capturas PNG o videos de scroll con zoom, directamente dentro de VS Code.**

[![VS Code](https://img.shields.io/badge/VS%20Code-%5E1.90-007ACC?logo=visualstudiocode&logoColor=white)](https://code.visualstudio.com/)
[![Versión](https://img.shields.io/github/v/release/JUXCHXX/md-toggle-viewer?color=2563eb&label=release)](https://github.com/JUXCHXX/md-toggle-viewer/releases/latest)
[![Licencia](https://img.shields.io/github/license/JUXCHXX/md-toggle-viewer?color=22c55e)](LICENSE)
[![Descargas](https://img.shields.io/github/downloads/JUXCHXX/md-toggle-viewer/total?color=f59e0b&label=descargas)](https://github.com/JUXCHXX/md-toggle-viewer/releases)

<img src="docs/estudio-video.png" alt="Estudio de video" width="880" />

</div>

---

## ✨ Qué hace

| | |
|---|---|
| 🔁 **Vista / Edición en la misma pestaña** | Renderiza el Markdown con GFM, sanitiza el HTML y te deja editar y guardar sin salir del editor. `Ctrl/Cmd+Alt+E` alterna, `Ctrl/Cmd+S` guarda. |
| 📸 **Estudio de imagen** | Captura como ventana estilo VS Code (sin Explorer), documento completo o recorte libre. Exporta PNG en alta resolución. |
| 🎨 **Fondos a tu gusto** | Color sólido, gradiente de 2–3 colores con ángulo y 6 presets, o **14 fondos incluidos**. |
| 🎬 **Video de scroll** | Convierte el README completo en un video vertical u horizontal con scroll suave, fondo animado y **puntos de zoom** ajustables. |
| 💾 **Todo local** | Sin cuentas, sin servidores, sin subir nada. La extensión es 100% cliente dentro de VS Code. |

---

## 🚀 Instalación

### Desde GitHub Releases (recomendado)

1. Descarga el archivo `.vsix` de la [última release](https://github.com/JUXCHXX/md-toggle-viewer/releases/latest).
2. Instálalo:

```bash
code --install-extension md-toggle-viewer-0.6.0.vsix
```

O en VS Code: **Extensiones → `…` → Install from VSIX…**

3. Recarga la ventana (`Developer: Reload Window`).

### Desde el código fuente

```bash
git clone https://github.com/JUXCHXX/md-toggle-viewer.git
cd md-toggle-viewer
npx --yes @vscode/vsce package
code --install-extension md-toggle-viewer-0.6.0.vsix
```

> Requiere VS Code `1.90+`. La generación de video usa `MediaRecorder` del webview (Chromium integrado de VS Code).

---

## 🧭 Primeros pasos

1. Abre un `.md`. Se muestra renderizado (o en edición si cambias `mdToggleViewer.startMode`).
2. Si no se abre con esta vista: clic derecho → **Abrir con… → Markdown Toggle (Vista / Edición)**, o ejecuta el comando **Markdown Toggle: Usar como editor predeterminado para .md**.
3. Pulsa **📷 Imagen** en la barra superior para abrir el **Estudio**.

---

## 📸 Estudio de imagen

<div align="center">
<img src="docs/estudio-imagen.png" alt="Estudio de imagen" width="820" />
</div>

El Estudio se organiza con una barra lateral (**Escena**, **Colores**, **Zoom**), vista previa en vivo y línea de tiempo en video.

- **Captura**
  - `Ventana`: el documento en una ventana estilo VS Code sin Explorer, con semáforo, pestaña y barra Vista/Edición.
  - `Completo`: todo el contenido en una sola imagen.
  - `Recorte`: arrastra un recuadro sobre la vista previa y exporta solo esa zona.
- **Fondo**
  - `Color`: sólido a elección.
  - `Gradiente`: 2 o 3 colores, ángulo libre y presets *Aurora, Atardecer, Neón, Océano, Rosa, Bosque*.
  - `Imágenes`: 14 fondos integrados (XDR abstracto, Líneas fluidas, Avión en las nubes, Casa en el campo, Palmeras al atardecer, Ola y noche estrellada, Montañas minimalistas, Ondulaciones azul, Paisaje atardecer, Pintura líquida, Playa tropical, Porsche al atardecer, Seda rosa, Estructura 3D).
- La configuración se recuerda entre sesiones.
- Guarda como `<archivo>-captura.png`, `<archivo>-completo.png` o `<archivo>-recorte.png`.

<div align="center">
<img src="docs/captura-ventana.png" alt="Captura de ventana" width="560" />
<img src="docs/captura-fondo.jpg" alt="Captura con fondo de imagen" width="560" />
</div>

---

## 🎬 Video de scroll

<div align="center">
<img src="docs/video-frame.jpg" alt="Frame de video con scroll y fondo" width="360" />
<img src="docs/video-zoom.jpg" alt="Frame de video con zoom en el punto marcado" width="360" />
</div>

El Estudio tiene una barra lateral con **Escena** (Imagen / Video y su formato), **Colores** (fondo) y **Zoom** (puntos), una vista previa central y, en video, la línea de tiempo abajo.

En **Escena → Video**:

- **Formatos**: `9:16`, `16:9`, `4:5`, `1:1`, `3:4`.
- **Calidad**: 720p, 1080p, 1440p (el lado corto; dimensiones siempre pares).
- **FPS**: 24, 30 o 60.
- **Duración**: de 5 a 40 segundos.
- **Formato de salida**: MP4 (H.264) o WebM (VP9) según lo soporte tu VS Code.
- **Fondo**: el mismo color, gradiente o imagen del estudio. En video, las imágenes de fondo tienen un leve efecto *Ken Burns*.
- **Puntos de zoom** (pestaña 🔍 Zoom o tarjetas de la línea de tiempo):
  - Haz **clic sobre la vista previa** y aparece un **círculo numerado justo en ese punto** (hasta 8). Se puede **arrastrar** para moverlo.
  - Elige **Acercar** (la cámara entra en ese punto) o **Alejar** (empieza cerca y se aleja con suavidad al llegar ahí).
  - Ajusta la **intensidad** de cada punto entre `1.2×` y `2.6×`.
  - El zoom se ancla **exactamente en el punto marcado**, con rampas suaves de entrada, mantenimiento y salida (curva *smootherstep*, 0.6–1.4 s), sin golpes. Si dos puntos coinciden, la cámara interpola el anclaje entre ambos.
- **Línea de tiempo** inferior: una tarjeta por punto de zoom (azul = Acercar, gris = Alejar); clic para seleccionarlo.
- El scroll usa una curva de suavizado (ease-in-out), así que empieza y termina despacio.
- El video se graba en tiempo real: una duración de 12 s tarda ~12 s en generarse.
- Se guarda como `<archivo>-scroll.mp4` o `<archivo>-scroll.webm`.

> Nota: los videos se generan con `canvas.captureStream` + `MediaRecorder`. La grabación ocurre en el webview de VS Code; no cierres el Estudio mientras se graba. `Esc` o **Cancelar** detiene la grabación.

---

## 🗂️ Fondos incluidos

Los 14 fondos están en [`media/backgrounds/`](media/backgrounds) (comprimidos a 1600 px para mantener ligera la extensión) y se acreditan a [xtrafondos.com](https://www.xtrafondos.com/).

---

## ⚙️ Comandos y configuración

| Comando | Descripción |
|---|---|
| `Markdown Toggle: Abrir con Vista/Edición` | Abre el `.md` actual con este editor. |
| `Markdown Toggle: Usar como editor predeterminado para .md` | Asocia `*.md` y `*.markdown` en `workbench.editorAssociations`. |

| Ajuste | Valores | Defecto |
|---|---|---|
| `mdToggleViewer.startMode` | `preview` · `edit` | `preview` |

---

## 🧱 Estructura

```
extension.js                 Proveedor del editor + puente de guardado
media/
  main.js                    Vista/Edición, estudio, motor de video
  style.css                  UI y tarjeta exportable
  marked.umd.js              Render Markdown
  purify.min.js              Sanitizado HTML
  html2canvas.min.js         Rasterizado de la ventana
  fix-webm-duration.js       Duración correcta en WebM
  backgrounds/               14 fondos + index.json
docs/                        Capturas para el README
```

---

## ⚠️ Límites conocidos

- Imágenes remotas sin cabeceras CORS no se pueden incrustar en las capturas ni en los videos.
- MP4 solo aparece si el `MediaRecorder` del webview soporta H.264; si no, se ofrece WebM.
- Archivos extremadamente largos (más de 16 000 px de alto) se rechazan para evitar capturas corruptas.

---

## 📄 Licencia

[MIT](LICENSE) © JUXCHXX
