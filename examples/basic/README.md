# example-basic

App de ejemplo que consume `@arcton/core` y muestra las capacidades del framework en un solo archivo, [`src/index.ts`](./src/index.ts).

## Uso

Desde la raíz del repositorio:

```bash
bun install
cd examples/basic
bun run dev
```

Escucha en http://localhost:3002. Usa el código fuente de los paquetes del workspace, así que no hace falta compilarlos.

## Rutas

| Ruta                                          | Qué muestra                                                                                                                  |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `GET /`                                       | un valor plano se mapea a JSON                                                                                               |
| `GET /health`                                 | middleware de ruta: agrega `X-Request-Id`                                                                                    |
| `GET /text`                                   | un `Response` propio se usa tal cual                                                                                         |
| `POST /echo`                                  | lectura directa del body con `ctx.request.json()`                                                                            |
| `GET /users/:id`                              | parámetro de path tipado                                                                                                     |
| `POST /users/:id/orders`                      | validación de `params`, `query` y `body` con Valibot                                                                         |
| `GET /api/status`                             | middleware con scope: `use('/api', ...)` exige `x-api-key: secret`                                                           |
| `POST /upload`                                | body `multipart/form-data`                                                                                                   |
| `POST /import`                                | parser propio para `text/csv` con `app.parser()`                                                                             |
| `GET /files/*path`                            | wildcard; existen `a/b.txt` y `readme.md`                                                                                    |
| `GET /profile`                                | `provide()` agrega `user` y `permissions` al contexto; exige `authorization: secret`                                         |
| `GET /products`, `GET /products/:id`          | módulo con prefijo montado con `app.use(products)`                                                                           |
| `WS /chat`                                    | WebSocket: envía `connected` al abrir y responde `echo: <mensaje>`                                                           |

El middleware global registra cada request en la consola y agrega `X-Response-Time` y `Access-Control-Allow-Origin: *`, también en las respuestas 404 y 405.

## Pruébalo

```bash
curl -i http://localhost:3002/health
curl http://localhost:3002/users/42

curl -X POST 'http://localhost:3002/users/42/orders?notify=true' \
  -H 'content-type: application/json' \
  -d '{"item":"libro","quantity":2}'

curl -H 'x-api-key: secret' http://localhost:3002/api/status
curl -H 'authorization: secret' http://localhost:3002/profile
curl -F name=ada http://localhost:3002/upload

curl -X POST http://localhost:3002/import \
  -H 'content-type: text/csv' \
  --data-binary $'name,age\nada,36'

curl http://localhost:3002/files/a/b.txt
curl http://localhost:3002/products/7
```

Con `"quantity":0` la orden responde `400` con los `issues` de Valibot; sin `x-api-key` o `authorization`, esas rutas responden `401`.

El WebSocket, desde la consola del navegador:

```js
const socket = new WebSocket('ws://localhost:3002/chat')
socket.onmessage = event => console.log(event.data)
socket.onopen = () => socket.send('hola')
```
