// request.url is always a serialized absolute URL (the Request constructor
// rejects relative ones, and the runtime has already resolved "..", "\\" and
// non-ASCII), so the pathname is the slice from the first "/" after the
// authority up to the first "?" or "#" — no second URL parse per request.
// Anything not shaped like "scheme://authority..." falls back to URL, resolved
// against a placeholder base so a relative url still routes instead of throwing.
export function pathnameOf(url: string): string {
  const schemeEnd = url.indexOf('://')
  if (schemeEnd > 0 && !/[/?#]/.test(url.slice(0, schemeEnd))) {
    let start = schemeEnd + 3
    while (start < url.length) {
      const c = url.charCodeAt(start)
      if (c === 47 || c === 63 || c === 35) break // "/", "?", "#"
      start++
    }
    if (start === url.length || url.charCodeAt(start) !== 47) return '/'
    let end = start + 1
    while (end < url.length) {
      const c = url.charCodeAt(end)
      if (c === 63 || c === 35) break
      end++
    }
    return url.slice(start, end)
  }
  return new URL(url, 'http://localhost').pathname
}

// The raw text between the first "?" and the fragment ('' if there is none);
// parsed only if ctx.query is actually read. A "?" after a "#" belongs to the
// fragment.
export function queryOf(url: string): string {
  const q = url.indexOf('?')
  if (q === -1) return ''
  const hash = url.indexOf('#')
  if (hash !== -1 && hash < q) return ''
  return hash === -1 ? url.slice(q + 1) : url.slice(q + 1, hash)
}

// URLSearchParams(string) drops one leading "?", but the URL's own query keeps
// it as part of the first name ("/p??a=1" has the key "?a"). Re-add it in that
// case so the parse matches new URL(u).searchParams and a proxy filtering args
// by name sees the same keys we do.
export function parseQuery(search: string): Record<string, string> {
  if (search.charCodeAt(0) === 63) search = '?' + search
  return Object.fromEntries(new URLSearchParams(search))
}
