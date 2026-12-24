# example-notes

Una API de notas completa: cuentas con contraseña, sesiones, SQLite, validación con Zod, permisos por usuario, OpenAPI y pruebas.

La página [Una app completa](https://arcton-web.vercel.app/es/docs/guides/complete-app) la explica pieza por pieza.

## Uso

Desde la raíz del repositorio:

```bash
bun install
cd examples/notes
bun run dev
bun test
```

Escucha en http://localhost:3000, con la referencia interactiva en http://localhost:3000/docs. Los datos se guardan en `notes.sqlite`.

| Variable        | Por defecto    | Qué hace                                         |
| --------------- | -------------- | ------------------------------------------------ |
| `PORT`          | `3000`         | puerto                                           |
| `DATABASE_PATH` | `notes.sqlite` | archivo de la base de datos                      |
| `NODE_ENV`      | —              | con `production`, los logs salen en líneas JSON  |

## Pruébala

```bash
curl -X POST localhost:3000/api/auth/register \
  -H 'content-type: application/json' \
  -d '{"email":"ana@example.com","password":"una contraseña larga"}'
# {"token":"..."}

curl -X POST localhost:3000/api/notes \
  -H 'authorization: Bearer <token>' \
  -H 'content-type: application/json' \
  -d '{"title":"Primera nota"}'
```
