// Confirmation /de/shop/bestaetigung/, /en/shop/confirmation/ (E04-REQ-20, -45, -53, -54): shows the
// answer of POST /api/orders from sessionStorage; there is no public read endpoint (AD-8).
// Story 2.6 (E04-REQ-99): subtotal, shipping and total incl. shipping; the Twint amount is the total. An answer
// without shipping (order stored before 2.6) shows only its total, without shipping row.
// Pure functions first (tested in site/test/checkout.test.ts), DOM code below; nothing runs on import.
import { formatLongDate, formatShortDate, paymentDeadline } from '../../../shared/src/dates.ts';
import { formatChf } from '../../../shared/src/products.ts';
import { checkoutUi, CONFIRMATION_KEY, fill } from '../checkout';
import { isLang, type Lang } from '../i18n';
import { isOrderConfirmation, type StoredConfirmation } from './checkout';

export function parseConfirmation(text: string | null | undefined): StoredConfirmation | undefined {
  if (!text) return undefined;
  try {
    const data = JSON.parse(text) as Partial<StoredConfirmation>;
    if (!isOrderConfirmation(data.order)) return undefined;
    return {
      order: data.order,
      email: typeof data.email === 'string' ? data.email : '',
      cartTotal: typeof data.cartTotal === 'number' ? data.cartTotal : data.order.total,
    };
  } catch {
    return undefined;
  }
}

/** Product names per slug from the build data of the page (both languages). */
export type ProductNames = Readonly<Record<string, Readonly<Record<Lang, string>>>>;

/**
 * What the page shows; the total always comes from the API answer (EXPERIENCE «Total vom Server weicht ab»).
 * Line names follow the page language (INV-1): the build data name when the slug is known, else the API name.
 */
export function confirmationView(stored: StoredConfirmation, lang: Lang, names: ProductNames = {}) {
  const { order } = stored;
  return {
    orderNumber: order.orderNumber,
    /** Subtotal and shipping rows, only when the answer has shipping (Story 2.6). */
    subtotal: order.shipping !== undefined ? formatChf(order.subtotal ?? order.total - order.shipping) : undefined,
    shipping: order.shipping !== undefined ? formatChf(order.shipping) : undefined,
    total: formatChf(order.total),
    /** Plain amount for copying into Twint: «107.00». */
    amountPlain: (order.total / 100).toFixed(2),
    deadline: formatLongDate(paymentDeadline(order.createdAt), lang),
    orderedOn: formatShortDate(new Date(order.createdAt), lang),
    priceChanged: stored.cartTotal !== order.total,
    lines: order.items.map((i) => `${i.quantity} × ${(Object.hasOwn(names, i.slug) && names[i.slug][lang]) || i.name} · ${formatChf(i.lineTotal)}`),
    email: stored.email,
  };
}

// --- DOM --------------------------------------------------------------------------------------------

function readStored(): StoredConfirmation | undefined {
  try {
    return parseConfirmation(window.sessionStorage.getItem(CONFIRMATION_KEY));
  } catch {
    return undefined;
  }
}

async function copy(value: string): Promise<boolean> {
  try {
    if (!navigator.clipboard) return false;
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}

export function initConfirmation(): void {
  const root = document.querySelector<HTMLElement>('[data-confirmation]');
  if (!root) return;
  const lang: Lang = isLang(root.dataset.lang) ? root.dataset.lang : 'de';
  const t = checkoutUi[lang];
  const stored = readStored();
  const none = root.querySelector<HTMLElement>('[data-confirmation-none]')!;
  const view = root.querySelector<HTMLElement>('[data-confirmation-order]')!;
  root.querySelector('[data-confirmation-nojs]')?.setAttribute('hidden', '');
  if (!stored) {
    none.hidden = false;
    view.hidden = true;
    return;
  }
  let names: ProductNames = {};
  try {
    names = JSON.parse(root.querySelector('[data-confirmation-names]')?.textContent ?? '{}') as ProductNames;
  } catch {
    // Without build data the API names are shown.
  }
  const v = confirmationView(stored, lang, names);
  const set = (selector: string, text: string) => root.querySelectorAll(selector).forEach((node) => (node.textContent = text));
  set('[data-order-number]', v.orderNumber);
  set('[data-order-total]', v.total);
  set('[data-order-subtotal]', v.subtotal ?? '');
  set('[data-order-shipping]', v.shipping ?? '');
  root.querySelectorAll<HTMLElement>('[data-order-subtotal-row], [data-order-shipping-row]').forEach((row) => (row.hidden = v.shipping === undefined));
  set('[data-ordered-on]', v.orderedOn);
  set('[data-step-amount]', fill(t.stepAmount, { amount: v.total }));
  set('[data-step-reference]', fill(t.stepReference, { number: v.orderNumber }));
  set('[data-deadline]', fill(t.deadline, { date: v.deadline }));
  set('[data-mail-sent]', fill(t.mailSent, { email: v.email }));
  root.querySelector<HTMLElement>('[data-mail-sent]')!.hidden = v.email === '';
  root.querySelector<HTMLElement>('[data-price-changed]')!.hidden = !v.priceChanged;
  const lines = root.querySelector<HTMLElement>('[data-order-lines]')!;
  lines.replaceChildren(
    ...v.lines.map((line) => {
      const li = document.createElement('li');
      li.textContent = line;
      return li;
    }),
  );

  root.querySelectorAll<HTMLButtonElement>('[data-copy]').forEach((button) => {
    const value = button.dataset.copy === 'amount' ? v.amountPlain : v.orderNumber;
    const label = button.textContent ?? '';
    const status = button.parentElement?.querySelector<HTMLElement>('[data-copy-status]');
    let timer: number | undefined;
    button.hidden = false;
    button.addEventListener('click', async () => {
      const ok = await copy(value);
      if (status) status.textContent = ok ? t.copied : t.copyFailed;
      button.textContent = ok ? t.copied : t.copyFailed;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        button.textContent = label;
        if (status) status.textContent = '';
      }, 2000);
    });
  });

  none.hidden = true;
  view.hidden = false;
  root.querySelector<HTMLElement>('h1[data-thanks]')?.focus();
}
