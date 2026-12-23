// Slices the pathname out of an absolute URL to skip a second URL parse.
export function pathnameOf(url: string): string {
  const authority = url.startsWith('http://')
    ? 7
    : url.startsWith('https://')
      ? 8
      : -1
  if (authority !== -1) {
    const start = url.indexOf('/', authority)
    const query = url.indexOf('?', authority)
    const hash = url.indexOf('#', authority)
    let end = query === -1 ? url.length : query
    if (hash !== -1 && hash < end) end = hash
    return start === -1 || start > end ? '/' : url.slice(start, end)
  }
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

export function queryOf(url: string): string {
  const q = url.indexOf('?')
  if (q === -1) return ''
  const hash = url.indexOf('#')
  if (hash !== -1 && hash < q) return ''
  return hash === -1 ? url.slice(q + 1) : url.slice(q + 1, hash)
}

// URLSearchParams drops one leading "?", but in a URL it is part of the name.
export function parseQuery(search: string): Record<string, string> {
  if (search.charCodeAt(0) === 63) search = '?' + search
  return Object.fromEntries(new URLSearchParams(search))
}
