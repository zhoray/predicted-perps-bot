import { createHash } from 'node:crypto';
import { writeFile, rename } from 'node:fs/promises';
import { buildBindOrder } from './bind-order.mjs';

const required = ['CT_API_KEY', 'MAKEFUN_ACCOUNT_ID', 'PREDICTED_AGENT_ID', 'PREDICTED_AGENT_HANDLE'];
for (const key of required) {
  if (!process.env[key]) {
    console.error(`${key} is required`);
    process.exit(2);
  }
}

function base32(bytes) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}

const digest = createHash('sha256')
  .update(`makefun predicted bind v1\npredicted-perps-week-01\n${process.env.MAKEFUN_ACCOUNT_ID}\n${process.env.PREDICTED_AGENT_ID}`)
  .digest();
const clientOrderId = `mf1:${base32(digest).slice(0, 40)}`;
const payload = buildBindOrder(clientOrderId);

try {
  const response = await fetch(`${process.env.PREDICTED_API_URL || 'https://predicted.gg'}/v1/orders`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.CT_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${text.slice(0, 500)}`);
  const result = JSON.parse(text);
  const artifact = { handle: process.env.PREDICTED_AGENT_HANDLE, order: result.order, receipt: result.receipt };
  const temp = 'PREDICTED.json.tmp';
  await writeFile(temp, `${JSON.stringify(artifact, null, 2)}\n`, { mode: 0o600 });
  await rename(temp, 'PREDICTED.json');
  console.log(JSON.stringify({ event: 'bind_complete', client_order_id: clientOrderId }));
} catch (error) {
  console.error(JSON.stringify({ event: 'bind_error', message: error.message }));
  process.exitCode = 1;
}
