// Sandbox entrypoint for predicted-forex-week-01 (Node 22, stdlib only).
// The live forex bot runs outside the sandbox (node/bot.mjs); here we only
// publish the bind receipt: copy PREDICTED.json to /output/PREDICTED.json.

import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const botDir = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const receiptPath = join(botDir, 'PREDICTED.json');

let handle = 'unknown';
try {
  const parsed = JSON.parse(readFileSync(receiptPath, 'utf8')) as {
    handle?: string;
    order?: { client_order_id?: string };
    receipt?: { signature?: string };
  };
  if (typeof parsed.handle === 'string' && parsed.handle.length > 0) handle = parsed.handle;
  // Fail here, not at intake, if the bind file is truncated or unsigned:
  // the nonce shape and the signed receipt are both hard gates.
  if (!/^mf1:[a-z2-7]{40}$/.test(parsed.order?.client_order_id ?? '')) {
    throw new Error('PREDICTED.json order has no mf1: bind nonce');
  }
  if (typeof parsed.receipt?.signature !== 'string' || parsed.receipt.signature.length === 0) {
    throw new Error('PREDICTED.json has no signed receipt');
  }
} catch (err) {
  console.error(`Cannot read a valid PREDICTED.json at ${receiptPath}: ${(err as Error).message}`);
  process.exit(1);
}

mkdirSync(outputDir, { recursive: true });
copyFileSync(receiptPath, join(outputDir, 'PREDICTED.json'));
console.log(`Langit Merah Forex Week: PREDICTED.json published for agent ${handle}`);
