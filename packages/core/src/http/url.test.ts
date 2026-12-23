import { expect, test } from 'bun:test'
import { parseQuery, pathnameOf, queryOf } from './url.ts'

const URLS = [
  'http://localhost/',
  'http://localhost',
  'http://localhost:3000/users/42',
  'http://localhost/users/42/',
  'http://localhost/a/b?x=1&y=two',
  'http://localhost/a?x=1&x=2&x=3',
  'http://localhost/a?',
  'http://localhost/a?#frag',
  'http://localhost/a#frag',
  'http://localhost/a#frag?x=1',
  'http://localhost/a?x=1#frag?y=2',
  'http://localhost/?x=1',
  'http://localhost?x=1',
  'http://[::1]:8080/v6/path?k=v',
  'http://[::1]/',
  'https://example.com/files/a%2Fb/c%20d',
  'http://localhost/caf%C3%A9?q=%C3%A9&r=a+b&s=%20',
  'http://localhost/a//b///c',
  'http://user:pw@localhost/p?x=1',
  'http://localhost/a?x=1&&y=&=z&w',
  'http://localhost/p??a=1',
  'http://localhost/p???a=1',
  'http://localhost/p?=x',
  'http://localhost/p?&&a=1&',
  'http://localhost/p?a=1?b=2',
  'http://localhost/p?a=b+c&d=e%20f&g=%2B',
  'http://localhost/p?#frag'
]

test('pathnameOf/queryOf match the WHATWG URL parse', () => {
  for (const u of URLS) {
    const parsed = new URL(u)
    expect(pathnameOf(u)).toBe(parsed.pathname)
    expect(parseQuery(queryOf(u))).toEqual(
      Object.fromEntries(parsed.searchParams)
    )
  }
})

test('pathnameOf falls back to URL for an unexpected shape', () => {
  expect(pathnameOf('file:/etc/hosts')).toBe(
    new URL('file:/etc/hosts').pathname
  )
})

test('pathnameOf resolves a relative url against a base instead of throwing', () => {
  expect(() => pathnameOf('/a/b?x=1')).not.toThrow()
  expect(pathnameOf('/a/b?x=1')).toBe('/a/b')
  expect(parseQuery(queryOf('/a/b?x=1'))).toEqual({ x: '1' })
})
