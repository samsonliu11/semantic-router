import { expect, type Page } from '@playwright/test'

import { mockAuthenticatedAppShell, routeActiveConfig, test } from './support/compiler'

// Uses the production Go compiler through its HTTP handler; only server data is a fixture.
// The kept route's prompt holds raw line breaks, which are part of its value.

const signal = 'SIGNAL keyword k {\n  operator: "OR"\n  keywords: ["one"]\n}\n'
const route = (name: string, plugin = '') =>
  `ROUTE ${name} {\n  PRIORITY 1\n  WHEN keyword("k")\n  MODEL "m" (reasoning = false)\n${plugin}}\n`
const kept = signal + route('keep', '  PLUGIN system_prompt { system_prompt: "one\n\n\ntwo" }\n')
// Indents the lines of a program, but not those that continue the prompt.
const recipe = (program: string) =>
  `RECIPE office {\n${program.replace(/^(?=.)(?!two")/gm, '  ')}}\n`

const editorOf = (page: Page) => page.getByRole('textbox', { name: 'Editor content', exact: true })

const showView = (page: Page, view: 'DSL' | 'Visual' | 'YAML') =>
  page.getByRole('radio', { name: view, exact: true }).click()

// A compiler request can still be in flight when a test ends.
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

for (const [title, query, source, expected] of [
  ['the default routing', '', kept + route('old'), kept],
  ['a recipe', '?scope=recipe:office', recipe(kept + route('old')), recipe(kept)],
]) {
  test(`keeps the blank lines of a prompt when another route of ${title} is deleted`, async ({
    page,
  }) => {
    await mockAuthenticatedAppShell(page)
    await routeActiveConfig(page, 'version: v0.5\nrecipes: [{name: default}]\n')
    // Without Monaco the DSL view is a plain text area.
    await page.route(/\/monacoSetup[^/]*$/, (request) => request.abort())
    await page.goto(`/builder${query}`)
    await showView(page, 'DSL')
    await editorOf(page).fill(source)
    await showView(page, 'Visual')

    const old = page.getByRole('button', { name: /^old\b/ })
    await old.first().click()
    await page.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(old).toHaveCount(0)

    await showView(page, 'DSL')
    await expect(editorOf(page)).toHaveValue(expected)
    // The YAML view compiles the working copy when it opens.
    await showView(page, 'YAML')
    const compiled = page.locator('pre').filter({ hasText: 'name: keep' })
    await expect(compiled).toHaveText(/system_prompt: \|-\n +one\n\n\n +two/)
  })
}
