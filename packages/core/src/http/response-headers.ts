// What a native set() would surely accept as is. Anything else goes to a
// native Headers right away, so an invalid name or value throws where it's set.
const PLAIN_NAME = /^[\w-]+$/
const PLAIN_VALUE = /^[\x20-\x7e]*$/

/**
 * The initial `ctx.response.headers`. It takes down set() calls, so they can be
 * made on the final Response: building one from a Headers copies it, which
 * costs more than the calls. Any other use turns it into a native Headers.
 */
class ResponseHeaders {
  #sets: string[] = []
  #native: Headers | undefined = undefined

  set(name: string, value: string): void {
    if (
      this.#native === undefined &&
      typeof name === 'string' &&
      typeof value === 'string' &&
      PLAIN_NAME.test(name) &&
      PLAIN_VALUE.test(value)
    ) {
      this.#sets.push(name, value)
    } else {
      this.toNative().set(name, value)
    }
  }

  toNative(): Headers {
    if (this.#native === undefined) {
      this.#native = new Headers()
      this.applyTo(this.#native)
    }
    return this.#native
  }

  /** `false` once native: `toNative()` then has all there is. */
  isRecording(): boolean {
    return this.#native === undefined
  }

  applyTo(headers: Headers): void {
    const sets = this.#sets
    for (let i = 0; i < sets.length; i += 2) headers.set(sets[i]!, sets[i + 1]!)
  }
}

// Every other member, including the ones only one runtime has.
for (const key of Reflect.ownKeys(Headers.prototype)) {
  if (key === 'constructor' || key === 'set' || key === Symbol.toStringTag) {
    continue
  }
  const { get } = Object.getOwnPropertyDescriptor(Headers.prototype, key)!
  Object.defineProperty(ResponseHeaders.prototype, key, {
    configurable: true,
    ...(get
      ? {
          get(this: ResponseHeaders) {
            return Reflect.get(this.toNative(), key)
          }
        }
      : {
          writable: true,
          value(this: ResponseHeaders, ...args: unknown[]) {
            const headers = this.toNative()
            return Reflect.apply(Reflect.get(headers, key), headers, args)
          }
        })
  })
}
Object.setPrototypeOf(ResponseHeaders.prototype, Headers.prototype)

export function createResponseHeaders(): Headers {
  return new ResponseHeaders() as unknown as Headers
}

/** `undefined` unless all that was done to `headers` is set(). */
export function recordedHeaders(headers: Headers): ResponseHeaders | undefined {
  const own = headers as unknown as ResponseHeaders
  return own instanceof ResponseHeaders && own.isRecording() ? own : undefined
}

export function toNativeHeaders(headers: Headers): Headers {
  const own = headers as unknown as ResponseHeaders
  return own instanceof ResponseHeaders ? own.toNative() : headers
}
