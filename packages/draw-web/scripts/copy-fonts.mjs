// Excalidraw loads its fonts from EXCALIDRAW_ASSET_PATH; ship them inside the bundle so drawing works offline.
import { cpSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Package "exports" hide package.json, so walk up to the hoisted node_modules.
const here = dirname(fileURLToPath(import.meta.url));
const pkgDir = [join(here, '../node_modules/@excalidraw/excalidraw'), join(here, '../../../node_modules/@excalidraw/excalidraw')].find(existsSync) ?? '';
const src = [join(pkgDir, 'dist/prod/fonts'), join(pkgDir, 'dist/fonts')].find(existsSync);
if (!src) { console.warn('fontes do Excalidraw não encontradas; usando CDN'); process.exit(0); }
cpSync(src, new URL('../dist/fonts', import.meta.url).pathname, { recursive: true });
console.log('✓ fontes copiadas de', src);
