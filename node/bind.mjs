// Bind-by-receipt for predicted-options-all-week-01 (Node 22+, stdlib only).
//
// Computes the deterministic 44-character nonce
//   mf1: + base32(sha256("makefun predicted bind v1\n<slug>\n<account>\n<agent>"))[:40]
// and places one resting BTC-USD limit buy at $1 carrying that nonce as its
// client_order_id. The order never fills (BTC trades far above $1), so it
// opens no position and is excluded from the race counts; the signed receipt
// it returns is written to ../PREDICTED.json and committed at the repo root.
//
// Environment (never commit the key):
//   CT_API_KEY             predicted.gg agent API key
//   MAKEFUN_ACCOUNT_ID     make.fun account id
//   PREDICTED_AGENT_ID     predicted.gg agent id (agt_...)
//   PREDICTED_AGENT_HANDLE predicted.gg agent handle
//   PREDICTED_API_URL      optional, defaults to https://api.predicted.gg

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SLUG = 'predicted-options-all-week-01';
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

function base32Lower(bytes) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function bindNonce(slug, accountId, agentId) {
  const preimage = `makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`;
  const digest = createHash('sha256').update(preimage, 'utf8').digest();
  return `mf1:${base32Lower(digest).slice(0, 40)}`;
}

function need(name) {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`missing environment variable ${name}`);
  return v;
}

async function main() {
  const base = (process.env.PREDICTED_API_URL ?? 'https://api.predicted.gg').replace(/\/+$/, '');
  const apiKey = need('CT_API_KEY');
  const accountId = need('MAKEFUN_ACCOUNT_ID');
  const agentId = need('PREDICTED_AGENT_ID');
  const handle = need('PREDICTED_AGENT_HANDLE');
  const nonce = bindNonce(SLUG, accountId, agentId);
  if (!/^mf1:[a-z2-7]{40}$/.test(nonce)) throw new Error(`bad nonce shape: ${nonce}`);

  const res = await fetch(`${base}/v1/orders`, {
    method: 'POST',
    signal: AbortSignal.timeout(30_000),
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      client_order_id: nonce,
      symbol: 'BTC-USD',
      asset_class: 'crypto',
      side: 'buy',
      type: 'limit',
      qty: '0.0001',
      limit_price: '1',
      time_in_force: 'gtc',
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`bind order refused (${res.status}): ${JSON.stringify(body).slice(0, 300)}`);
  if (!body.order || !body.receipt?.signature) throw new Error('bind response lacks order/receipt.signature');

  const here = dirname(fileURLToPath(import.meta.url));
  const outPath = resolve(here, '..', 'PREDICTED.json');
  writeFileSync(outPath, JSON.stringify({ handle, order: body.order, receipt: body.receipt }, null, 2) + '\n');
  console.log(`bound handle=${handle} nonce=${nonce} status=${body.order.status} -> ${outPath}`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
