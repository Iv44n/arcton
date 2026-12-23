import { expect, test } from 'bun:test'

test('the bundled package reads NODE_ENV at runtime', async () => {
  const { outputs } = await Bun.build({
    entrypoints: [`${import.meta.dir}/../index.ts`],
    target: 'node',
    packages: 'external'
  })
  const code = await outputs[0]!.text()

  expect(code).toMatch(/options\.env \?\? NODE_ENV \?\? "development"/)
})
