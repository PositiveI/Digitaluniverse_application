// Test products (Story 2.4): the build catalogue holds no listed product while every product is hidden
// (seed rules), so container and checkout tests use this catalogue: the four products of content/products/
// with the seed mapping, listed with prices (texts, image ids and sizes are the real ones).
import { fileURLToPath } from 'node:url';
import { toPublicCatalog, type PublicCatalog } from '../../shared/src/products.ts';
import { seedProducts } from '../../shared/src/seed.ts';
import type { Product } from '../src/shop';

const content = fileURLToPath(new URL('../../content', import.meta.url));
const prices: Record<string, number> = {
  'ebike-chain-butler': 3900,
  'sup-board-lock': 4250,
  'windsurf-nose-guard': 2950,
  'action-cam-hardcase': 5500,
};
/** Story 2.6: one product with another shipping than the default 500, so notes and totals differ per product. */
const shippings: Record<string, number> = { 'windsurf-nose-guard': 800 };

export const fixtureCatalog: PublicCatalog = toPublicCatalog(
  seedProducts(content, { wwwRules: false, now: new Date('2026-12-25T08:00:00Z') }).products.map((p) => ({
    ...p,
    status: 'visible' as const,
    price: prices[p.slug] ?? 1000,
    shipping: shippings[p.slug] ?? 500,
  })),
  7,
  new Date('2026-12-25T09:00:00Z'),
);

/** The four products, listed, by order. */
export const fixtureProducts: readonly Product[] = fixtureCatalog.products;

export const fixture = (slug: string): Product => {
  const product = fixtureProducts.find((p) => p.slug === slug);
  if (!product) throw new Error(`no fixture ${slug}`);
  return product;
};
