// Shrinks a chosen photo in the browser before the upload (Story 2.5, E04-REQ-88, AD-36): two variants, l with
// a long edge of at most 1400 px and s with at most 640 px, never enlarged. WebP 0.82 where the browser encodes
// WebP, otherwise JPEG 0.82; PNG only for an image with transparency when there is no WebP encoder (JPEG would
// turn transparent areas black). No editing, no cropping: only the size changes.
import { IMAGE_EDGE, type ImageVariant, type UploadType } from '../../../../shared/src/products.ts';
import { scaledSize } from '../../admin';

export const IMAGE_QUALITY = 0.82;

export interface ResizedImage {
  /** Type of both variants (the upload request's contentType). */
  readonly type: UploadType;
  readonly variants: Readonly<Record<ImageVariant, Blob>>;
  /** Size of the variant l (stored with the product). */
  readonly width: number;
  readonly height: number;
  /** Width of the original (hint «Das Bild ist nur 800 px breit …»). */
  readonly sourceWidth: number;
}

function canvasOf(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function toBlob(canvas: HTMLCanvasElement, type: UploadType, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

let webpSupport: Promise<boolean> | undefined;

/** Whether this browser encodes WebP (Safari before 17 falls back to PNG in toBlob). */
export function canEncodeWebp(): Promise<boolean> {
  webpSupport ??= toBlob(canvasOf(1, 1), 'image/webp', IMAGE_QUALITY).then((blob) => blob?.type === 'image/webp');
  return webpSupport;
}

function hasTransparency(bitmap: ImageBitmap): boolean {
  const size = scaledSize(bitmap.width, bitmap.height, 256);
  const context = canvasOf(size.width, size.height).getContext('2d', { willReadFrequently: true });
  if (!context) return false;
  context.drawImage(bitmap, 0, 0, size.width, size.height);
  const pixels = context.getImageData(0, 0, size.width, size.height).data;
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i] < 255) return true;
  return false;
}

/** The output type for a source (see header). */
export function outputType(webp: boolean, sourceType: UploadType, transparent: boolean): UploadType {
  if (webp) return 'image/webp';
  return sourceType === 'image/png' && transparent ? 'image/png' : 'image/jpeg';
}

async function variant(bitmap: ImageBitmap, edge: number, type: UploadType): Promise<{ blob: Blob; width: number; height: number }> {
  const size = scaledSize(bitmap.width, bitmap.height, edge);
  const canvas = canvasOf(size.width, size.height);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('canvas');
  if (type === 'image/jpeg') {
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, size.width, size.height);
  }
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, 0, 0, size.width, size.height);
  const blob = await toBlob(canvas, type, IMAGE_QUALITY);
  if (!blob || blob.type !== type) throw new Error('encode');
  return { blob, ...size };
}

/** Both variants of a checked file; throws when the browser cannot decode or encode it. */
export async function resizeImage(file: Blob, sourceType: UploadType): Promise<ResizedImage> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    const webp = await canEncodeWebp();
    const type = outputType(webp, sourceType, !webp && sourceType === 'image/png' && hasTransparency(bitmap));
    const l = await variant(bitmap, IMAGE_EDGE.l, type);
    const s = await variant(bitmap, IMAGE_EDGE.s, type);
    return { type, variants: { l: l.blob, s: s.blob }, width: l.width, height: l.height, sourceWidth: bitmap.width };
  } finally {
    bitmap.close();
  }
}
