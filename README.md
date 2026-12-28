<p align="center"><img src="assets/icons/rustudio-128.png" width="88" height="88" alt=""></p>
<h1 align="center">Júpiter Studio</h1>
<p align="center">Editor de lugares de Roblox y scripts Luau para Android, con MCP propio.</p>

Júpiter Studio es una versión modificada de [IMO Studio](https://github.com/imnotnathan99-dev/IMO-Studio) (de @imnotnathan99), que a su vez se basa en [RuStudio](https://github.com/rustudio-org/rustudio). El editor es trabajo de ellos.

## Descargar o compilar el APK

- **Descargar:** en **Releases**, elige `arm64-v8a` (casi todos los celulares) o `armeabi-v7a` (32 bits). Pide Android 9 o más.
- **Compilar:** pestaña **Actions → Compilar APK → Run workflow**. Al terminar, el APK aparece en **Releases**.
- **Actualizar sin desinstalar:** guarda tu llave en **Settings → Secrets and variables → Actions** como secreto `KEYSTORE_B64`. Sin ella cada APK sale con otra firma. Nunca subas la llave al repo.
- **Servidor MCP por defecto:** en la misma pantalla, pestaña **Variables**, crea `JUPITER_RELAY_ORIGIN` con `https://tu-dominio`.

## MCP

El servidor y sus instrucciones están en [tools/mcp-server](tools/mcp-server/README.md).

## Qué cambió respecto a IMO Studio (28 dic 2026)

- Nombre, icono e identificador de la app (`io.github.kryon67.jupiterstudio`), para que se instale aparte.
- Servidor MCP con OAuth, en lugar del Worker de Cloudflare.
- Builder Sans como fuente por defecto; se quitó la fuente de Minecraft.
- Se quitaron los binarios ya compilados y se rehízo la compilación en GitHub Actions.

## Avisos

Proyecto no oficial, sin relación con Roblox Corporation ni con los autores originales. Usar clientes no oficiales con servicios de Roblox puede poner en riesgo tu cuenta. Nunca compartas tu contraseña ni tu cookie.

[GPL-3.0-only](LICENSE) · [Créditos](CREDITS.md) · [Notas de IMO Studio](IMO-STUDIO.md) · [Documentación original](UPSTREAM.md)
