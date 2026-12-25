// Twint QR image under the fixed path /shop/twint-qr.png (E04-REQ-20, E04-REQ-53): shown on the
// confirmation and offered for download from the own domain. The file is content/shop/twint-qr.png,
// delivered by the operator (OQ-2); until then it is a placeholder marked PLATZHALTER (release gate).
// Built on every stage; the release gate keeps www closed while the QR is a placeholder.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { APIRoute } from 'astro';
import { shopEnabled } from '../../shop';

/** content/shop/ seen from the site workspace (astro build runs in site/). */
export const SHOP_CONTENT_DIR = join(process.cwd(), '..', 'content', 'shop');

export function getStaticPaths() {
  if (!shopEnabled()) return [];
  return [{ params: { name: 'twint-qr' } }];
}

export const GET: APIRoute = ({ params }) => {
  const bytes = readFileSync(join(SHOP_CONTENT_DIR, `${params.name}.png`));
  return new Response(new Uint8Array(bytes), { headers: { 'Content-Type': 'image/png' } });
};
