# MultiClaude IA

App de escritorio para centralizar proyectos y abrir varias sesiones de agentes
(`Claude Code`, `Codex` y `OpenCode`) desde un panel visual.

## Arranque

```powershell
npm install
npm start
```

Tambien puedes ejecutar `MULTICLAUDE.cmd` en Windows. Para usarlo en modo rapido
sin empaquetar, ejecuta `MULTICLAUDE_RAPIDO_DEV.cmd`.

Para comprobar dependencias y comandos instalados:

```powershell
npm run doctor
```

Para generar un `.exe` portable:

```powershell
npm run build:win
```

El ejecutable se genera en `dist/`.

## Controles

- `F1`: seleccionar proyecto
- `F2`: abrir Claude Code en el proyecto activo
- `F3`: abrir Codex en el proyecto activo
- `F4`: abrir OpenCode en el proyecto activo
- `Ctrl+N`: anadir proyecto por ruta
- `Alt+Izquierda / Alt+Derecha`: cambiar de pestana
- `Ctrl+Q`: salir

## Configuracion

Los proyectos se guardan localmente en `config/projects.json`. Ese archivo esta
ignorado por Git para que cada ordenador tenga sus propias rutas.

Al clonar el repo en otro PC, empieza sin rutas. Puedes anadirlas desde el panel
o copiar `config/projects.example.json` a `config/projects.json` si quieres crear
el archivo manualmente.

Mas detalles en `docs/USAGE.md`.
