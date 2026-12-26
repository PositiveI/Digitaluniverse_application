// Paths and image attributes of the shop that the build and the browser share (Story 2.5): shop.ts (build only)
// re-exports them, scripts/catalog-live.ts uses them for cards, teasers and the detail route made in the browser.
import { formatChf, IMAGE_EDGE, type PublicImage } from '../../shared/src/products.ts';
import { detailSlugs, groupLiveSlugs, type Lang } from './i18n';

/** Path of the catalogue or of a product page: shopPath('de') -> '/de/shop/'. Same slug in both languages. */
export function shopPath(lang: Lang, slug?: string): string {
  return slug ? `/${lang}/shop/${slug}/` : `/${lang}/shop/`;
}

/**
 * Detail route of a product without a static page (Story 2.5, AD-35, noindex): '/de/shop/artikel/?id=<slug>',
 * '/en/shop/item/?id=<slug>'.
 */
export function detailPath(lang: Lang, slug: string): string {
  return `/${lang}/shop/${detailSlugs[lang]}/?id=${encodeURIComponent(slug)}`;
}

/**
 * Artikelgruppen: live route of a group without a static page (noindex): '/de/shop/gruppe/?id=<slug>',
 * '/en/shop/group/?id=<slug>'. A static group page is shopPath(lang, slug), like a product page.
 */
export function groupLivePath(lang: Lang, slug: string): string {
  return `/${lang}/shop/${groupLiveSlugs[lang]}/?id=${encodeURIComponent(slug)}`;
}

/** Long edge of the small variant `-s` (AD-36: 640 px; the large one 1400 px since Story 2.5). */
export const SMALL_IMAGE_EDGE = IMAGE_EDGE.s;

/**
 * srcset of a catalogue image: small variant with its width (long edge 640 px) and the large one; undefined
 * when the image is not larger than the small variant (both variants are then the same size, e.g. seed images).
 */
export function imageSrcset(image: Pick<PublicImage, 'src' | 'srcSmall' | 'width' | 'height'>): string | undefined {
  const scale = SMALL_IMAGE_EDGE / Math.max(image.width, image.height);
  if (scale >= 1) return undefined;
  return `${image.srcSmall} ${Math.round(image.width * scale)}w, ${image.src} ${image.width}w`;
}

/** Story 2.6, E04-REQ-92: words before the shipping amount at every product price, in the page language (INV-1). */
export const SHIPPING_NOTE = { de: 'zzgl. Versand', en: 'plus shipping' } as const satisfies Record<Lang, string>;

/**
 * Story 2.6, E04-REQ-92: the shipping note of a product price, «zzgl. Versand CHF 5.00» / «plus shipping CHF 5.00»;
 * empty without price (sold out without amount, template cards before the live catalogue fills them) or shipping.
 */
export function shippingNote(lang: Lang, price: number | null, shipping: number | null): string {
  return price === null || shipping === null ? '' : `${SHIPPING_NOTE[lang]} ${formatChf(shipping)}`;
}
