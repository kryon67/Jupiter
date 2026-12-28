# Servidor MCP de Júpiter Studio

Conecta la app del celular con Claude. Es un solo archivo (`server.ts`) para Bun, sin base de datos.

1. Súbelo a un hosting con HTTPS. En Railway: servicio desde este repo con carpeta raíz `tools/mcp-server`, y genera un dominio.
2. En la app: **MCP Server → Cloud MCP relay**, pega `https://tu-dominio` y toca **Apply**. Activa MCP y espera **Connected**.
3. Toca **Copy URL** y agrega ese enlace en Claude como conector personalizado.
4. La página muestra un código de 4 números. Aprueba en la app solo si es el mismo.

Seguridad: el servidor ve lo que pasa entre Claude y la app, así que usa uno tuyo. Cambiar el token en la app desconecta a todos los clientes para siempre; "revocar" dura hasta que el servidor se reinicie. Con la variable `ALLOWED_SESSION` (los 16 caracteres del enlace) solo acepta tu celular.

Pruebas: `bun test`.
