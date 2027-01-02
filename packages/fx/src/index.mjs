import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

export const FX_ASSETS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const FX_ASSET_FILES = new Map([
    ['assets/fx-core.lib.js', path.join(FX_ASSETS_DIR, 'fx-core.lib.js')],
    ['assets/topup-quote.lib.js', path.join(FX_ASSETS_DIR, 'topup-quote.lib.js')],
]);

export const FxCore = require('./fx-core.lib.js');
export const TopupQuote = require('./topup-quote.lib.js');
