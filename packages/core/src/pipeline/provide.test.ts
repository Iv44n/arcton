import { expect, test } from 'bun:test'
import type { Context } from '@arcton/contracts'
import { makeCtx, runPipeline } from '../test-support/pipeline.ts'
import type { Step } from './step.ts'

test('provide → handler: handler sees what was provided', async () => {
  const steps: Step[] = [
    { kind: 'provide', fn: () => ({ user: { id: 'u1' } }) }
  ]
  const ctx = makeCtx()

  const body = await runPipeline(
    steps,
    c => ({ userId: (c as unknown as { user: { id: string } }).user.id }),
    ctx
  )

  expect(body).toEqual({ userId: 'u1' })
  expect((ctx as unknown as { user: unknown }).user).toEqual({ id: 'u1' })
})

test('provide → provide → handler: composition, the second reads the first', async () => {
  const steps: Step[] = [
    { kind: 'provide', fn: () => ({ user: { id: 'u1' } }) },
    {
      kind: 'provide',
      fn: ctx => ({
        permissions: [(ctx as unknown as { user: { id: string } }).user.id]
      })
    }
  ]
  const ctx = makeCtx() as unknown as { user: unknown; permissions: unknown }

  await runPipeline(steps, () => undefined, ctx as unknown as Context)

  expect(ctx.user).toEqual({ id: 'u1' })
  expect(ctx.permissions).toEqual(['u1'])
})

test('provide → use → handler: use sees what was provided before it', async () => {
  let sawUserInUse: unknown
  const steps: Step[] = [
    { kind: 'provide', fn: () => ({ user: { id: 'u1' } }) },
    {
      kind: 'use',
      fn: async (ctx, next) => {
        sawUserInUse = (ctx as unknown as { user: unknown }).user
        await next()
      }
    }
  ]
  const ctx = makeCtx()

  const body = await runPipeline(
    steps,
    c => ({ userId: (c as unknown as { user: { id: string } }).user.id }),
    ctx
  )

  expect(sawUserInUse).toEqual({ id: 'u1' })
  expect(body).toEqual({ userId: 'u1' })
})

test('use → provide → handler: pre-code sees nothing, post-code sees it', async () => {
  let sawInPre: unknown
  let sawInPost: unknown
  const steps: Step[] = [
    {
      kind: 'use',
      fn: async (ctx, next) => {
        sawInPre = (ctx as unknown as { user: unknown }).user // provide() hasn't run yet
        await next()
        sawInPost = (ctx as unknown as { user: unknown }).user // it has, by now
      }
    },
    { kind: 'provide', fn: () => ({ user: { id: 'u1' } }) }
  ]

  await runPipeline(steps, () => undefined, makeCtx())

  expect(sawInPre).toBeUndefined()
  expect(sawInPost).toEqual({ id: 'u1' })
})

test('provide → use → provide → handler: use only sees what came before it (pre-code)', async () => {
  let sawUserInPre: unknown
  let sawPermissionsInPre: unknown
  let sawPermissionsInPost: unknown

  const steps: Step[] = [
    { kind: 'provide', fn: () => ({ user: { id: 'u1' } }) },
    {
      kind: 'use',
      fn: async (ctx, next) => {
        const c = ctx as unknown as { user: unknown; permissions: unknown }
        sawUserInPre = c.user
        sawPermissionsInPre = c.permissions // registered before the second provide()
        await next()
        sawPermissionsInPost = c.permissions // it already ran by now
      }
    },
    { kind: 'provide', fn: () => ({ permissions: ['admin'] }) }
  ]
  const ctx = makeCtx()

  const body = await runPipeline(
    steps,
    c => {
      const typed = c as unknown as { user: unknown; permissions: unknown }
      return { user: typed.user, permissions: typed.permissions }
    },
    ctx
  )

  expect(sawUserInPre).toEqual({ id: 'u1' })
  expect(sawPermissionsInPre).toBeUndefined() // the critical assertion
  expect(sawPermissionsInPost).toEqual(['admin'])
  expect(body).toEqual({ user: { id: 'u1' }, permissions: ['admin'] })
})

test('a throwing provide() propagates, catchable by an outer use() with try/catch', async () => {
  const steps: Step[] = [
    {
      kind: 'use',
      fn: async (_ctx, next) => {
        try {
          await next()
        } catch (err) {
          return { caught: (err as Error).message }
        }
      }
    },
    {
      kind: 'provide',
      fn: () => {
        throw new Error('auth failed')
      }
    }
  ]

  const body = await runPipeline(steps, () => undefined, makeCtx())

  expect(body).toEqual({ caught: 'auth failed' })
})

test('async provide(): the value is available once it resolves', async () => {
  const steps: Step[] = [
    {
      kind: 'provide',
      fn: async () => {
        await new Promise(resolve => setTimeout(resolve, 5))
        return { user: { id: 'delayed' } }
      }
    }
  ]
  const ctx = makeCtx()

  await runPipeline(steps, () => undefined, ctx)

  expect((ctx as unknown as { user: unknown }).user).toEqual({ id: 'delayed' })
})
