#!/usr/bin/env node
// Smoke-check that every page kind renders without a server error.
// Static routes are hit directly; one real slug per dynamic route is resolved
// from the catalog API so a broken SSR path (e.g. a crashing transitive dep)
// surfaces as a non-2xx/3xx exit code instead of silently shipping.

import { dynamicRoutes, staticRoutes } from './lib/routes.mjs'

const BASE_URL = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/+$/, '')
const TIMEOUT_MS = Number(process.env.WEB_DEBUG_TIMEOUT || 25000)

function firstSlug(payload) {
  const list = Array.isArray(payload) ? payload : Object.values(payload ?? {})
  const entry = list.find(item => typeof item?.slug === 'string' && item.slug && item.slug === item.slug.trim())
  return entry?.slug
}

function fetchWithTimeout(route) {
  return fetch(`${BASE_URL}${route}`, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
    redirect: 'manual',
  })
}

function failureDetail(error) {
  return error instanceof SyntaxError ? 'invalid JSON' : error.cause?.code || error.message
}

async function resolveDynamicRoutes(failures) {
  const routes = []
  for (const { api, path } of dynamicRoutes) {
    let status = 'ERR'
    try {
      const res = await fetchWithTimeout(api)
      status = res.status
      if (!res.ok) {
        failures.push({ route: api, status, detail: 'cannot resolve detail route' })
        continue
      }
      const slug = firstSlug(await res.json())
      if (slug) routes.push(path(slug))
      else failures.push({ route: api, status, detail: 'no valid slug' })
    } catch (error) {
      failures.push({ route: api, status, detail: failureDetail(error) })
    }
  }
  return routes
}

function isHealthy(status) {
  return status >= 200 && status < 400
}

async function main() {
  const failures = []
  const dynamic = await resolveDynamicRoutes(failures)
  const routes = [...staticRoutes, ...dynamic]
  const total = staticRoutes.length + dynamicRoutes.length

  console.log(`web-debug → ${BASE_URL} (${total} routes)\n`)

  for (const route of routes) {
    let status = 0
    let ms = 0
    try {
      const started = Date.now()
      const result = await fetchWithTimeout(route)
      status = result.status
      ms = Date.now() - started
    } catch (error) {
      const detail = failureDetail(error)
      failures.push({ route, status: 'ERR', detail })
      console.log(`  ✗ ${route.padEnd(38)} ERR   ${detail}`)
      continue
    }

    const mark = isHealthy(status) ? '✓' : '✗'
    console.log(`  ${mark} ${route.padEnd(38)} ${status}   ${ms}ms`)
    if (!isHealthy(status)) failures.push({ route, status })
  }

  console.log('')
  if (failures.length) {
    console.error(`web-debug FAILED: ${failures.length}/${total} route(s) unhealthy`)
    for (const f of failures) console.error(`  - ${f.route} → ${f.status}${f.detail ? ` (${f.detail})` : ''}`)
    process.exit(1)
  }

  console.log(`web-debug OK: all ${routes.length} routes healthy`)
}

main().catch(error => {
  console.error('web-debug crashed:', error)
  process.exit(1)
})
