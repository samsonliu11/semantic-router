import { expect, type Page } from '@playwright/test'

import { mockAuthenticatedAppShell, routeActiveConfig, test } from './support/compiler'

// Uses the production Go compiler through its HTTP handler; only server data is a fixture.
// The decompiled DSL writes the non-breaking space in the route's name as an escape.
const config = `version: v0.5
providers:
  models:
    - name: model-a
      backend_refs:
        - name: local
          endpoint: localhost:8000
          protocol: http
recipes:
  - name: default
    signals:
      keywords:
        - name: office_terms
          operator: OR
          keywords: [desk]
    decisions:
      - name: "office\\u00a0hours"
        priority: 100
        rules:
          operator: AND
          conditions:
            - type: keyword
              name: office_terms
        modelRefs:
          - model: model-a
      - name: other_route
        priority: 50
        rules:
          operator: AND
          conditions:
            - type: keyword
              name: office_terms
        modelRefs:
          - model: model-a
`

// A hand-written source: header-like text in a string and a comment, an indented route, and a
// comment after the header of a recipe.
const signal = `SIGNAL keyword notes {
  operator: "OR"
  keywords: ["see
ROUTE r {
}"]
}
`
const route = `  ROUTE r {
    PRIORITY 1
    WHEN keyword("notes")
    MODEL "model-a" (reasoning = false)
  }
`
const recipe = (statements: string) => `
RECIPE office { # ROUTE desk {
  SIGNAL keyword desk_terms {
    operator: "OR"
    keywords: ["desk"]
  }

  ROUTE desk {
${statements}
  }
}
`
const desk = `    PRIORITY 2
    WHEN keyword("desk_terms")
    MODEL "model-a" (reasoning = false)`
const source = `${signal}\n${route}${recipe(desk)}`

const openSource = async (page: Page, compilerServer: string, query = '') => {
  await mockAuthenticatedAppShell(page)
  await routeActiveConfig(page, config)
  await page.route('**/api/dsl/active', async (route) => {
    const parsed = await fetch(`${compilerServer}/api/dsl/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source }),
    })
    const body = (await parsed.json()) as object
    await route.fulfill({
      json: {
        dsl: source,
        ...body,
        source: { hash: 'e2e', bytes: source.length },
        readonly: false,
      },
    })
  })
  await page.goto(`/builder${query}`)
}

const entity = (page: Page, name: RegExp) => page.getByRole('button', { name })

const savePriority = async (page: Page, priority: string) => {
  await page.getByLabel(/^Priority\b/).fill(priority)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
}

// The YAML view compiles the working copy when it opens.
const compileWorkingCopy = async (page: Page) => {
  const compiled = page.waitForResponse('**/api/dsl/compile')
  await page.getByRole('radio', { name: 'YAML', exact: true }).click()
  const response = await compiled
  const { yaml, diagnostics } = (await response.json()) as {
    yaml: string
    diagnostics: Array<{ level: string }> | null
  }
  expect((diagnostics ?? []).filter(({ level }) => level === 'error')).toEqual([])
  return { yaml, source: (response.request().postDataJSON() as { source: string }).source }
}

// A compiler request can still be in flight when a test ends.
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('saves and deletes a Builder route whose name the YAML export escapes', async ({ page }) => {
  await mockAuthenticatedAppShell(page)
  await routeActiveConfig(page, config)
  await page.goto('/builder')

  await entity(page, /^office\shours\b/).click()
  await savePriority(page, '777')
  const saved = await compileWorkingCopy(page)
  expect(saved.yaml).toContain('priority: 777')
  expect(saved.yaml).not.toContain('priority: 100')

  await page.getByRole('radio', { name: 'Visual', exact: true }).click()
  await entity(page, /^office\shours\b/).click()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(entity(page, /^office\shours\b/)).toHaveCount(0)
  expect((await compileWorkingCopy(page)).yaml).not.toContain('priority: 777')
})

test('saves an indented Builder route and leaves header-like text alone', async ({
  page,
  compilerServer,
}) => {
  await openSource(page, compilerServer)

  await entity(page, /^r\b/).click()
  await savePriority(page, '777')

  const saved = await compileWorkingCopy(page)
  expect(saved.source).toBe(
    `${signal}
ROUTE r {
  PRIORITY 777

  WHEN keyword("notes")

  MODEL "model-a" (reasoning = false)

}
${recipe(desk).slice(1)}`,
  )
  expect(saved.yaml).toContain('priority: 777')
})

test('deletes an indented Builder route and leaves header-like text alone', async ({
  page,
  compilerServer,
}) => {
  await openSource(page, compilerServer)

  await entity(page, /^r\b/).click()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(entity(page, /^r\b/)).toHaveCount(0)

  expect((await compileWorkingCopy(page)).source).toBe(signal + recipe(desk))
})

test('saves a Builder route below a comment after the recipe header', async ({
  page,
  compilerServer,
}) => {
  await openSource(page, compilerServer, '?scope=recipe:office')

  await entity(page, /^desk\b/).click()
  await savePriority(page, '778')

  const saved = await compileWorkingCopy(page)
  const savedDesk = `    PRIORITY 778

    WHEN keyword("desk_terms")

    MODEL "model-a" (reasoning = false)
`
  expect(saved.source).toBe(`${signal}\n${route}${recipe(savedDesk)}`)
  expect(saved.yaml).toContain('priority: 778')
})
