# Uso de MultiClaude IA

MultiClaude IA es un panel TUI para trabajar con varios proyectos y agentes en
la misma terminal.

## Flujo recomendado

1. Ejecuta `npm install`.
2. Arranca con `npm start` o doble click en `MULTICLAUDE.cmd`.
3. Selecciona un proyecto.
4. Abre una o varias sesiones con `F2`, `F3` o `F4`.

## Agentes

- `F2` ejecuta `claude`.
- `F3` ejecuta `codex`.
- `F4` ejecuta `opencode`.

Los comandos deben estar instalados y disponibles en el `PATH` de Windows.

## Proyectos

El selector carga proyectos desde `config/projects.json`.

Puedes editar:

```json
{
  "baseDirs": [
    "C:\\Users\\dmarin\\source\\repos",
    "G:\\Codigo\\SolucionesIA"
  ],
  "projects": []
}
```

`baseDirs` se escanea automaticamente. `projects` guarda proyectos anadidos a
mano o desde `Ctrl+N`.

## Salida

Usa `Ctrl+Q` para cerrar el panel. Ese comando intenta cerrar tambien las
sesiones abiertas.
