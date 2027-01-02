import { expect, type Page } from '@playwright/test'

import { mockAuthenticatedAppShell, routeActiveConfig, test } from './support/compiler'

// Uses the production Go compiler through its HTTP handler. Monaco takes the line breaks of an
// empty editor from the browser's platform, so a Windows user agent gives CRLF on any system.
const PLATFORM = {
  Windows: 'Windows NT 10.0; Win64; x64',
  macOS: 'Macintosh; Intel Mac OS X 10_15_7',
}

const recipe = (text: string) => `RECIPE office {
  SIGNAL keyword k {
    operator: "OR"
    keywords: ["${text}"]
  }
  ROUTE r {
    PRIORITY 1
    WHEN keyword("k")
    MODEL "m"
  }
}
`

async function pasteIntoEmptyEditor(page: Page, text: string): Promise<void> {
  const editor = page.locator('.vsr-dsl-editor .monaco-editor').first()
  await editor.locator('.view-lines').click({ timeout: 40_000 })
  await page.evaluate((value) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', value)
    document.activeElement!.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
    )
  }, text)
  await expect(editor).toContainText('RECIPE office')
}

// The YAML view sends the whole source to the compiler, with its line breaks as they are.
async function compiledSource(
  page: Page,
): Promise<{ source: string; yaml: string; error?: string }> {
  const answered = page.waitForResponse('**/api/dsl/compile')
  await page.getByRole('radio', { name: 'YAML', exact: true }).click()
  const response = await answered
  const { source } = response.request().postDataJSON() as { source: string }
  const { yaml, error } = (await response.json()) as { yaml: string; error?: string }
  return { source, yaml, error }
}

async function raisePriority(page: Page): Promise<void> {
  await page.getByRole('radio', { name: 'Visual', exact: true }).click()
  await page.getByRole('button', { name: /^r\b/ }).first().click()
  await page.getByLabel(/^Priority\b/).fill('7')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('[data-sonner-toast]').first()).toContainText('Saved r')
}

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

for (const { platform, name, text, keyword } of [
  {
    platform: 'Windows',
    name: 'a CRLF line break',
    text: 'first\nsecond',
    keyword: '- "first\\r\\nsecond"',
  },
  {
    platform: 'Windows',
    name: 'a backslash before a CRLF line break',
    text: 'first \\\nsecond',
    keyword: '- "first \\\\\\r\\nsecond"',
  },
  { platform: 'macOS', name: 'an LF line break', text: 'first\nsecond', keyword: '- |-' },
] as const) {
  test.describe(`on ${platform}`, () => {
    test.use({
      userAgent: `Mozilla/5.0 (${PLATFORM[platform]}) AppleWebKit/537.36 Chrome/140.0.0.0`,
    })

    test(`saving a route keeps ${name} in the string of a signal`, async ({ page }) => {
      await mockAuthenticatedAppShell(page)
      await routeActiveConfig(page, { status: 502, body: 'bad gateway' })
      await page.goto('/builder?mode=dsl')
      await pasteIntoEmptyEditor(page, recipe(text))

      const pasted = platform === 'Windows' ? recipe(text).replace(/\n/g, '\r\n') : recipe(text)
      const before = await compiledSource(page)
      expect(before.source).toBe(pasted)
      expect(before.error).toBeUndefined()
      expect(before.yaml).toContain(keyword)

      await raisePriority(page)
      const after = await compiledSource(page)
      const route = pasted.indexOf('  ROUTE r')
      expect(after.source.slice(0, route)).toBe(pasted.slice(0, route))
      expect(after.source).toContain('PRIORITY 7')
      expect(after.error).toBeUndefined()
      expect(after.yaml).toContain(keyword)
      expect(after.yaml).toContain('priority: 7')
    })
  })
}
