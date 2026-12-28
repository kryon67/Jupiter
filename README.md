<p align="center">
  <img src="assets/icons/rustudio-128.png" width="88" height="88" alt="Júpiter Studio">
</p>
<h1 align="center">Júpiter Studio</h1>
<p align="center">Editor de lugares de Roblox y scripts Luau para Android, con servidor MCP propio.</p>

## Características principales

- **Identidad propia:** nombre, icono e identificador de paquete (`io.github.kryon67.jupiterstudio`) para instalarlo de forma independiente.
- **MCP integrado con OAuth:** conecta herramientas externas mediante tu propio servidor con autenticación OAuth.
- **Interfaz cuidada:** incluye Builder Sans como tipografía por defecto.
- **Compilación transparente:** los binarios no se incluyen en el repositorio; todo se genera desde GitHub Actions.

## Descargar o compilar el APK

- **Descargar:** ve a **Releases** y elige `arm64-v8a` (la mayoría de los dispositivos modernos) o `armeabi-v7a` (32 bits). Requiere **Android 9 o superior**.
- **Compilar:** abre la pestaña **Actions → Compilar APK → Run workflow**. Al finalizar, el APK estará disponible en **Releases**.
- **Actualizar sin desinstalar:** en **Settings → Secrets and variables → Actions**, añade tu llave de firma como el secreto `KEYSTORE_B64`. Sin ella, cada compilación generará una firma distinta. *Nunca subas el archivo de la llave al repositorio.*
- **Servidor MCP por defecto:** en la misma sección, dentro de la pestaña **Variables**, define `JUPITER_RELAY_ORIGIN` con `https://tu-dominio`.

## Servidor MCP

La configuración y las instrucciones de uso están disponibles en [tools/mcp-server](tools/mcp-server/README.md).

## Avisos

- Proyecto no oficial, sin afiliación con Roblox Corporation.
- El uso de clientes no oficiales con servicios de Roblox puede poner en riesgo tu cuenta.
- Nunca compartas tu contraseña ni tu cookie de sesión.

[Licencia GPL-3.0-only](LICENSE)
