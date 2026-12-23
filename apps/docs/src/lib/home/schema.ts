/**
 * One schema and what comes out of it. `scripts/check-home.ts` compiles the
 * type, sends the request and compares the OpenAPI document.
 */
export const schemaCode = `app.post('/users', {
  body: z.object({
    name: z.string(),
    age: z.number().min(18)
  }),
  handler: ctx => createUser(ctx.body)
})`;

export const schemaPrelude = `import { Arcton } from '@arcton/core'
import { openapi } from '@arcton/openapi'
import { z } from 'zod'

const createUser = (user: { name: string; age: number }) => user
const app = Arcton()
`;

export const schemaType = `{
  name: string
  age: number
}`;

export const schemaRequest = `{ "name": "Ada", "age": 12 }`;

export const schemaIssue = {
  status: 400,
  path: ["age"],
  message: "Too small: expected number to be >=18",
} as const;

export const schemaDocument = `{
  "type": "object",
  "properties": {
    "name": { "type": "string" },
    "age": { "type": "number", "minimum": 18 }
  },
  "required": ["name", "age"]
}`;
