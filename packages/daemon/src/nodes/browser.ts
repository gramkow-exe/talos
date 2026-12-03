import { join } from 'node:path';
import type { NodeDef } from './types.ts';
import { COMMON_FIELDS } from './types.ts';
import { BROWSER_PROFILES_DIR } from '../paths.ts';

// Playwright is optional (npm run browser:setup). Uses the installed Google Chrome by default,
// so no browser download is needed.
async function loadPlaywright(): Promise<any> {
  const name = 'playwright';
  try { return await import(name); } catch {
    throw new Error('Playwright não instalado. Rode: npm run browser:setup');
  }
}

const EXAMPLE = [
  { action: 'goto', url: 'https://example.com' },
  { action: 'eval', script: 'document.title', as: 'titulo' },
  { action: 'screenshot', as: 'print' },
];

export const browserNodes: NodeDef[] = [
  {
    type: 'browser.steps', category: 'browser', label: 'Navegador (passos)', icon: 'safari',
    description: 'Automação determinística: abrir, clicar, preencher, extrair, screenshot.',
    inputs: true, outputs: ['out'],
    fields: [
      { key: 'steps', label: 'Passos (JSON)', type: 'json', required: true, default: EXAMPLE,
        help: 'Ações: goto(url), click(selector), fill(selector,value), press(key), wait(ms|selector), text(selector,as), html(selector,as), attr(selector,name,as), eval(script,as), screenshot(as,fullPage)' },
      { key: 'browser', label: 'Navegador', type: 'select', default: 'chrome', options: [
        { value: 'chrome', label: 'Google Chrome instalado' }, { value: 'chromium', label: 'Chromium do Playwright' }] },
      { key: 'headless', label: 'Invisível (headless)', type: 'boolean', default: true },
      { key: 'profile', label: 'Perfil persistente (para sites logados)', type: 'string', placeholder: 'ex.: trabalho' },
      ...COMMON_FIELDS,
    ],
    async run(ctx) {
      const pw = await loadPlaywright();
      let steps: any[] = ctx.config.steps;
      if (typeof steps === 'string') steps = JSON.parse(steps);
      const launch: any = { headless: ctx.config.headless !== false };
      if (ctx.config.browser !== 'chromium') launch.channel = 'chrome';
      let browser: any; let context: any;
      if (ctx.config.profile) {
        context = await pw.chromium.launchPersistentContext(join(BROWSER_PROFILES_DIR, String(ctx.config.profile)), launch);
      } else {
        browser = await pw.chromium.launch(launch);
        context = await browser.newContext();
      }
      const onAbort = () => { context.close().catch(() => {}); browser?.close().catch(() => {}); };
      ctx.signal.addEventListener('abort', onAbort, { once: true });
      const page = context.pages()[0] ?? await context.newPage();
      const data: Record<string, any> = {};
      const screenshots: string[] = [];
      try {
        for (const [i, s] of steps.entries()) {
          ctx.log(`${i + 1}. ${s.action} ${s.url ?? s.selector ?? ''}`);
          switch (s.action) {
            case 'goto': await page.goto(s.url, { waitUntil: s.waitUntil ?? 'domcontentloaded' }); break;
            case 'click': await page.click(s.selector); break;
            case 'fill': await page.fill(s.selector, String(s.value ?? '')); break;
            case 'press': await page.keyboard.press(s.key); break;
            case 'wait': if (s.selector) await page.waitForSelector(s.selector); else await page.waitForTimeout(Number(s.ms) || 1000); break;
            case 'text': data[s.as ?? `text${i}`] = s.all ? await page.locator(s.selector).allInnerTexts() : (await page.locator(s.selector).first().innerText()).trim(); break;
            case 'html': data[s.as ?? `html${i}`] = await page.locator(s.selector ?? 'body').first().innerHTML(); break;
            case 'attr': data[s.as ?? `attr${i}`] = await page.locator(s.selector).first().getAttribute(s.name); break;
            case 'eval': data[s.as ?? `eval${i}`] = await page.evaluate(s.script); break;
            case 'screenshot': {
              const path = ctx.services.artifactPath(`${s.as ?? 'screenshot' + i}.png`);
              await page.screenshot({ path, fullPage: !!s.fullPage });
              data[s.as ?? `screenshot${i}`] = path; screenshots.push(path);
              break;
            }
            default: throw new Error(`Ação desconhecida: ${s.action}`);
          }
        }
        return { output: { ...data, url: page.url(), title: await page.title(), screenshots } };
      } finally {
        ctx.signal.removeEventListener('abort', onAbort);
        await context.close().catch(() => {});
        await browser?.close().catch(() => {});
      }
    },
  },
];
