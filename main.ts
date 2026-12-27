// Harbor Theta Shield — sandbox entrypoint (Node 22, standard library only).
// The make.fun grader runs this offline with no secrets. Its single job is to
// hand the signed bind receipt to the scorer: copy PREDICTED.json from the
// repository root (/bot) into /output, byte for byte, and fail loudly if the
// receipt is missing so a broken entry never grades as a silent empty one.
// The live options bot itself runs outside the sandbox (see node/bot.mjs).

import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const repoRoot = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const receiptPath = join(repoRoot, 'PREDICTED.json');

if (!existsSync(receiptPath)) {
  console.error(`bind receipt not found at ${receiptPath}`);
  process.exit(1);
}

mkdirSync(outputDir, { recursive: true });
copyFileSync(receiptPath, join(outputDir, 'PREDICTED.json'));
console.log('PREDICTED.json copied to output');
