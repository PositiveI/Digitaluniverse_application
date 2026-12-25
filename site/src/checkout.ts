// Cart, checkout and confirmation (E04 Story 2.2): paths, texts DE/EN (EXPERIENCE «Neue Shop-Texte»,
// «Fehlertexte», «State Patterns») and the product data the browser scripts get from the build.
// Pure module without Astro or Node API: the browser scripts import it.
import { checkoutSlugs, confirmationSlugs, termsSlugs, type Lang } from './i18n';
import type { CatalogEntry, ProductStatus } from '../../shared/src/products.ts';
import type { ErrorField } from '../../shared/src/order-input.ts';

export function checkoutPath(lang: Lang): string {
  return `/${lang}/shop/${checkoutSlugs[lang]}/`;
}

export function confirmationPath(lang: Lang): string {
  return `/${lang}/shop/${confirmationSlugs[lang]}/`;
}

export function termsPath(lang: Lang): string {
  return `/${lang}/${termsSlugs[lang]}/`;
}

/** Fixed path of the Twint QR image (content/shop/twint-qr.png), same domain, also for download (E04-REQ-53). */
export const TWINT_QR_PATH = '/shop/twint-qr.png';
/** Order API behind CloudFront /api/* (AD-4). */
export const ORDERS_API = '/api/orders';
/** Seconds without answer after which the checkout counts the API as unreachable (E04-REQ-16). */
export const ORDER_TIMEOUT_MS = 15_000;

/** Storage keys: cart in localStorage, order attempt and confirmation in sessionStorage (never cookies, AD-12). */
export const CART_KEY = 'du-cart';
export const ATTEMPT_KEY = 'du-order-attempt';
export const CONFIRMATION_KEY = 'du-order-confirmation';

/** What the browser needs of a product (build data, never trusted by the API). */
export interface ClientProduct extends CatalogEntry {
  readonly status: ProductStatus;
  /** Small image of the product (/data/shop/img/<slug>/<id>-s.<ext>), if it has one. */
  readonly image?: string;
}

const fieldTexts = {
  de: {
    name: 'Gib deinen Vor- und Nachnamen ein.',
    email: 'Die Adresse braucht ein @ und eine Domain, zum Beispiel name@beispiel.ch.',
    street: 'Gib Strasse und Hausnummer ein.',
    extra: 'Der Adresszusatz ist zu lang, höchstens 100 Zeichen.',
    zip: 'Gib eine Schweizer Postleitzahl mit 4 Ziffern ein.',
    city: 'Gib den Ort ein.',
    country: 'Ich liefere nur in die Schweiz. Gib eine Schweizer Adresse ein.',
  },
  en: {
    name: 'Enter your first and last name.',
    email: 'The address needs an @ and a domain, for example name@example.ch.',
    street: 'Enter street and house number.',
    extra: 'Address line 2 is too long, at most 100 characters.',
    zip: 'Enter a Swiss postcode with 4 digits.',
    city: 'Enter the town.',
    country: 'I only deliver within Switzerland. Enter a Swiss address.',
  },
} as const satisfies Record<Lang, Record<ErrorField, string>>;

export const checkoutUi = {
  de: {
    // Product page and cart link
    addToCart: 'In den Warenkorb',
    maxInCart: 'Höchstmenge im Warenkorb',
    inCart: 'Im Warenkorb: {n} Stück.',
    toCheckout: 'Zur Kasse →',
    cart: 'Warenkorb',
    cartLabel: 'Warenkorb, {n} Teile',
    cartLabelOne: 'Warenkorb, 1 Teil',
    cartLabelEmpty: 'Warenkorb, leer',
    noJs: 'Zum Bestellen braucht der Shop JavaScript. Schalte es ein oder schreib mir:',
    soldOutAsk: 'Dieses Teil ist zurzeit ausverkauft. Frag per Mail nach, wann es wieder kommt:',
    // Checkout
    checkoutTitle: 'Kasse',
    checkoutDescription: 'Warenkorb und Bestellung im Shop von Digital Universe.',
    continueShopping: '← Weiter einkaufen',
    emptyCart: 'Dein Warenkorb ist leer.',
    emptyHint: 'Leg im Shop ein Teil in den Warenkorb, dann kannst du hier bestellen.',
    toShop: 'Zum Shop',
    cartHeading: 'Warenkorb',
    yourDetails: 'Deine Angaben',
    each: '{price} pro Stück',
    quantityOf: 'Menge {name}',
    less: 'Eins weniger',
    more: 'Eins mehr',
    remove: 'Entfernen',
    removed: '{name} entfernt.',
    undo: 'Rückgängig',
    lineSoldOut: 'Ausverkauft, nicht mehr bestellbar.',
    lineHidden: 'Nicht mehr im Shop.',
    lineNoPrice: 'Zurzeit nicht bestellbar.',
    lineRejected: 'Ausverkauft, nicht mehr bestellbar. Entfern das Teil, dann kannst du bestellen.',
    fullName: 'Vor- und Nachname',
    email: 'E-Mail',
    emailHint: 'Hierhin schicke ich Zahlungsanweisung und Statusmeldungen.',
    street: 'Strasse und Hausnummer',
    addressExtra: 'Adresszusatz',
    optional: '(optional)',
    zip: 'PLZ',
    city: 'Ort',
    country: 'Land',
    countrySwiss: 'Schweiz · Lieferung nur Schweiz',
    honeypot: 'Website (bitte leer lassen)',
    summary: 'Zusammenfassung',
    parts: '{n} Teile',
    partsOne: '1 Teil',
    /** Story 2.6, E04-REQ-94: subtotal of the lines, shipping with its amount, total incl. shipping. */
    subtotal: 'Zwischensumme',
    shippingSwiss: 'Versand in der Schweiz',
    total: 'Total',
    payWithTwint: 'Bezahlen mit Twint, QR-Code nach dem Bestellen',
    placeOrder: 'Verbindlich bestellen',
    sending: 'Bestellung wird gesendet …',
    blockedHint: 'Entfern zuerst das Teil, das nicht mehr bestellbar ist.',
    agbBefore: 'Mit «Verbindlich bestellen» akzeptierst du die ',
    agbLink: 'AGB',
    agbAfter: '. Deine Angaben nutze ich nur für diese Bestellung (',
    privacyLink: 'Datenschutz',
    agbEnd: ').',
    summaryTitle: 'Bitte prüf {n} Angaben',
    summaryTitleOne: 'Bitte prüf 1 Angabe',
    storageBlocked: 'Dein Browser speichert den Warenkorb nicht. Bestell, bevor du die Seite verlässt.',
    // Errors on top (Fehlertexte)
    failedTitle: 'Deine Bestellung ist nicht angekommen.',
    failedText: 'Dein Warenkorb und deine Angaben bleiben hier. Versuch es in einer Minute nochmals.',
    rateLimitedTitle: 'Gerade kommen zu viele Anfragen an.',
    rateLimitedText: 'Versuch es in einer Minute nochmals.',
    cartInvalidTitle: 'Dein Warenkorb ist leer oder hat eine ungültige Menge.',
    cartInvalidText: 'Lade die Seite neu.',
    offlineTitle: 'Du bist offline.',
    offlineText: 'Deine Angaben bleiben hier.',
    // Confirmation
    confirmationTitle: 'Bestätigung',
    noOrderTitle: 'Keine offene Bestellung in diesem Browser.',
    noOrderText: 'Hast du gerade bestellt? Die Zahlungsanweisung mit QR-Code steht auch in der Mail «Bestellung DU-… eingegangen».',
    orderLabel: 'Bestellung',
    thanks: 'Danke, deine Bestellung ist eingegangen.',
    thanksLead: 'Jetzt fehlt nur noch die Zahlung mit Twint. Sobald sie da ist, drucke ich dein Teil und versende es innert 7 Tagen.',
    priceChanged: 'Der Preis hat sich geändert. Massgebend ist das Total oben.',
    payTitle: 'Mit Twint bezahlen',
    amount: 'Betrag',
    reference: 'Mitteilung',
    copyAmount: 'Betrag kopieren',
    copyNumber: 'Nummer kopieren',
    copy: 'Kopieren',
    copied: 'Kopiert',
    copyFailed: 'Bitte von Hand kopieren',
    qrAlt: 'Twint-QR-Code von Digital Universe',
    qrDownload: 'QR-Code als Bild sichern',
    stepScan: 'Öffne Twint auf deinem Handy und scanne den QR-Code.',
    stepAmount: 'Gib den Betrag {amount} ein.',
    stepReference: 'Schreib die Bestellnummer {number} als Mitteilung dazu.',
    samePhoneTitle: 'Bezahlst du mit diesem Handy?',
    samePhone: 'Screenshot in Twint laden:',
    phoneStep1: 'Mach einen Screenshot vom QR-Code unten.',
    phoneStep2: 'Öffne Twint, tipp auf «QR-Code scannen» und wähl das Bild aus deinen Fotos.',
    phoneStep3: 'Gib Betrag und Bestellnummer als Mitteilung ein.',
    nextTitle: 'So geht es weiter',
    stepOrdered: 'Bestellt',
    stepPaid: 'Bezahlt',
    stepProduction: 'In Produktion',
    stepShipped: 'Versendet',
    waiting: 'wartet',
    nextNote: 'Zu jedem Schritt bekommst du eine Mail. Lieferung innert 7 Tagen ab Zahlungseingang.',
    yourOrder: 'Deine Bestellung',
    inclShipping: 'inkl. Versand',
    mailSent: 'Die Zahlungsanweisung habe ich dir auch an {email} geschickt. Kommt keine Mail, schau im Spam-Ordner nach.',
    deadline: 'Bitte bezahl bis {date}. Ohne Zahlung innert 14 Tagen storniere ich die Bestellung.',
  },
  en: {
    addToCart: 'Add to cart',
    maxInCart: 'Maximum in cart',
    inCart: 'In your cart: {n}.',
    toCheckout: 'Checkout →',
    cart: 'Cart',
    cartLabel: 'Cart, {n} parts',
    cartLabelOne: 'Cart, 1 part',
    cartLabelEmpty: 'Cart, empty',
    noJs: 'Ordering needs JavaScript. Turn it on or write to me:',
    soldOutAsk: 'This part is sold out right now. Ask by email when it is back:',
    checkoutTitle: 'Checkout',
    checkoutDescription: 'Cart and order in the Digital Universe shop.',
    continueShopping: '← Continue shopping',
    emptyCart: 'Your cart is empty.',
    emptyHint: 'Add a part to the cart in the shop, then you can order here.',
    toShop: 'To the shop',
    cartHeading: 'Cart',
    yourDetails: 'Your details',
    each: '{price} each',
    quantityOf: 'Quantity {name}',
    less: 'One less',
    more: 'One more',
    remove: 'Remove',
    removed: '{name} removed.',
    undo: 'Undo',
    lineSoldOut: 'Sold out, no longer available.',
    lineHidden: 'No longer in the shop.',
    lineNoPrice: 'Not available right now.',
    lineRejected: 'Sold out, no longer available. Remove it to place your order.',
    fullName: 'First and last name',
    email: 'Email',
    emailHint: 'I send the payment details and status updates here.',
    street: 'Street and number',
    addressExtra: 'Address line 2',
    optional: '(optional)',
    zip: 'Postcode',
    city: 'Town',
    country: 'Country',
    countrySwiss: 'Switzerland · Delivery within Switzerland only',
    honeypot: 'Website (leave empty)',
    summary: 'Summary',
    parts: '{n} parts',
    partsOne: '1 part',
    subtotal: 'Subtotal',
    shippingSwiss: 'Shipping within Switzerland',
    total: 'Total',
    payWithTwint: 'Pay with Twint, QR code after ordering',
    placeOrder: 'Place binding order',
    sending: 'Sending your order …',
    blockedHint: 'First remove the part that is no longer available.',
    agbBefore: 'By placing the order you accept the ',
    agbLink: 'terms',
    agbAfter: '. I use your details only for this order (',
    privacyLink: 'privacy',
    agbEnd: ').',
    summaryTitle: 'Please check {n} entries',
    summaryTitleOne: 'Please check 1 entry',
    storageBlocked: 'Your browser does not store the cart. Order before you leave the page.',
    failedTitle: 'Your order did not get through.',
    failedText: 'Your cart and details stay here. Try again in a minute.',
    rateLimitedTitle: 'Too many requests right now.',
    rateLimitedText: 'Try again in a minute.',
    cartInvalidTitle: 'Your cart is empty or has an invalid quantity.',
    cartInvalidText: 'Reload the page.',
    offlineTitle: 'You are offline.',
    offlineText: 'Your details stay here.',
    confirmationTitle: 'Confirmation',
    noOrderTitle: 'No open order in this browser.',
    noOrderText: 'Did you just order? The payment details with the QR code are also in the mail «Order DU-… received».',
    orderLabel: 'Order',
    thanks: 'Thank you, your order has been received.',
    thanksLead: 'All that is missing now is the payment with Twint. As soon as it is in, I print your part and ship it within 7 days.',
    priceChanged: 'The price has changed. The total above applies.',
    payTitle: 'Pay with Twint',
    amount: 'Amount',
    reference: 'Message',
    copyAmount: 'Copy amount',
    copyNumber: 'Copy number',
    copy: 'Copy',
    copied: 'Copied',
    copyFailed: 'Please copy by hand',
    qrAlt: 'Twint QR code of Digital Universe',
    qrDownload: 'Save QR code as image',
    stepScan: 'Open Twint on your phone and scan the QR code.',
    stepAmount: 'Enter the amount {amount}.',
    stepReference: 'Add the order number {number} as the message.',
    samePhoneTitle: 'Paying on this phone?',
    samePhone: 'Load a screenshot in Twint:',
    phoneStep1: 'Take a screenshot of the QR code below.',
    phoneStep2: 'Open Twint, tap «Scan QR code» and choose the picture from your photos.',
    phoneStep3: 'Enter the amount and the order number as the message.',
    nextTitle: 'What happens next',
    stepOrdered: 'Ordered',
    stepPaid: 'Paid',
    stepProduction: 'In production',
    stepShipped: 'Shipped',
    waiting: 'waiting',
    nextNote: 'You get a mail at every step. Delivery within 7 days of payment.',
    yourOrder: 'Your order',
    inclShipping: 'incl. shipping',
    mailSent: 'I have also sent the payment details to {email}. No mail? Check your spam folder.',
    deadline: 'Please pay by {date}. Without payment within 14 days I cancel the order.',
  },
} as const satisfies Record<Lang, Record<string, string>>;

export type CheckoutTexts = (typeof checkoutUi)[Lang];

/** Error text of a form field (EXPERIENCE «Fehlertexte»); country_not_allowed has its own text. */
export function fieldErrorText(lang: Lang, field: ErrorField, code: 'invalid_field' | 'country_not_allowed'): string {
  return code === 'country_not_allowed' ? fieldTexts[lang].country : fieldTexts[lang][field];
}

/** Replaces {key} in a text: fill('Im Warenkorb: {n} Stück.', { n: 2 }). */
export function fill(text: string, values: Record<string, string | number>): string {
  return text.replace(/\{(\w+)\}/g, (match, key: string) => (Object.hasOwn(values, key) ? String(values[key]) : match));
}

/** Product data for the browser: slug, status, price, shipping (Story 2.6), names and an optional thumbnail. */
export function clientProducts(
  products: ReadonlyArray<CatalogEntry>,
  images: Readonly<Record<string, string>> = {},
): ClientProduct[] {
  return products.map((p) => ({
    slug: p.slug,
    status: p.status,
    price: p.price,
    shipping: p.shipping,
    name: { de: p.name.de, en: p.name.en },
    ...(images[p.slug] ? { image: images[p.slug] } : {}),
  }));
}

/**
 * Product data of the checkout from a public catalogue (Story 2.4): the listed products with their small
 * image, plus each hidden slug as a hidden entry (a cart line shows «Nicht mehr im Shop.»; the catalogue
 * has no name for it, so name and thumbnail come from `known` (the build data of the page) when it has
 * the product, the slug only as last fallback). A product in neither list was deleted: its line drops out.
 */
export function catalogClientProducts(
  catalog: {
    readonly products: readonly (CatalogEntry & { readonly images: readonly { readonly srcSmall: string }[] })[];
    readonly hidden: readonly string[];
  },
  known: readonly ClientProduct[] = [],
): ClientProduct[] {
  const listed = clientProducts(
    catalog.products,
    Object.fromEntries(catalog.products.filter((p) => p.images[0]).map((p) => [p.slug, p.images[0].srcSmall])),
  );
  const hidden = catalog.hidden
    .filter((slug) => !catalog.products.some((p) => p.slug === slug))
    .map((slug): ClientProduct => {
      const built = known.find((p) => p.slug === slug);
      return {
        slug,
        status: 'hidden',
        price: null,
        shipping: null,
        name: built ? { de: built.name.de, en: built.name.en } : { de: slug, en: slug },
        ...(built?.image ? { image: built.image } : {}),
      };
    });
  return [...listed, ...hidden];
}
