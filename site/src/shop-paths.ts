// Paths and image attributes of the shop that the build and the browser share (Story 2.5): shop.ts (build only)
// re-exports them, scripts/catalog-live.ts uses them for cards, teasers and the detail route made in the browser.
import { IMAGE_EDGE, type PublicImage } from '../../shared/src/products.ts';
import { detailSlugs, type Lang } from './i18n';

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
