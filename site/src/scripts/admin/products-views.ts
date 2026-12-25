// Page «Artikel» of the admin (Story 2.4, EXPERIENCE «Artikel», mockup artikel.html): list with order mode
// and the section «Gelöscht», editor with status, price, texts DE/EN, image preview with the 3D checkbox,
// change log, delete with inline confirmation, save bar. Saving publishes at once (status «Ausgeblendet» is
// the draft). Every node comes from el(); product texts only ever as text nodes or input values (AD-21).
// Not here (Story 2.5): create, image upload/replace/sort, editing alt texts.
import type { ProductStatus, StoredProduct } from '../../../../shared/src/products.ts';
import { LIMITS, productStatuses } from '../../../../shared/src/products.ts';
import {
  catalogStale,
  checkForm,
  deleteConfirm,
  deletedLine,
  deletedNotice,
  DRAFT_KEY,
  draftText,
  errorSummaryTitle,
  fieldErrors,
  fieldId,
  formFromProduct,
  leaveText,
  logLine,
  moveItem,
  moveLabel,
  movedNote,
  orderItems,
  parsePrice,
  parseProductDraft,
  priceInputText,
  positionAnnouncement,
  productRow,
  PRODUCTS_PATH,
  productStatusLabel,
  productText,
  listSummary,
  sameForm,
  sameOrder,
  saveButtonLabel,
  saveStateText,
  shopPath,
  smallImageUrl,
  statusChangeHint,
  statusOptionText,
  wwwHints,
  type AdminUser,
  type FieldError,
  type ProductErrorKind,
  type ProductForm,
  type ProductList,
  type ProductLogEntry,
  type SaveState,
} from '../../admin';
import { Unauthorized, type ApiResult } from './api';
import { deleteProduct, getProduct, listProducts, productHistory, republishCatalog, saveOrder, updateProduct, versionFromEtag } from './products-api';
import { el, fill, link, messageView, notice, type Child, type Navigate } from './views';

/** What the page needs from app.ts. */
export interface ProductsContext {
  readonly token: string;
  readonly me: AdminUser;
  readonly navigate: Navigate;
  /** Replaces the page content (and the document title). */
  show(view: HTMLElement): void;
  /** Session expired: to the login, back to the current path afterwards. */
  login(): void;
}

interface Flash {
  readonly kind: 'error' | 'neutral';
  readonly title: string;
  readonly text?: string;
}

/** Notice for the next list view (after delete, after «Reihenfolge speichern»). */
let flash: Flash | undefined;

interface EditorHandle {
  dirty(): boolean;
  confirmLeave(path: string, proceed: () => void): void;
  dispose(): void;
}

let editor: EditorHandle | undefined;

/**
 * Navigation inside the admin while the editor has unsaved changes: shows the inline confirmation and
 * returns true (the caller waits for «Verwerfen und wechseln», which calls proceed).
 */
export function guardNavigation(path: string, proceed: () => void): boolean {
  if (!editor || !editor.dirty()) return false;
  editor.confirmLeave(path, proceed);
  return true;
}

/** Leaves the editor: removes the beforeunload warning. app.ts calls it before every view change. */
export function leaveProducts(): void {
  const current = editor;
  editor = undefined;
  current?.dispose();
}

async function guarded(ctx: ProductsContext, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error) {
    if (error instanceof Unauthorized) {
      leaveProducts();
      ctx.login();
      return;
    }
    throw error;
  }
}

function button(label: string, kind: 'primary' | 'secondary' | 'danger', onclick: () => void, attrs: Record<string, string | boolean | undefined> = {}): HTMLButtonElement {
  return el('button', { type: 'button', class: `btn btn-${kind}`, ...attrs, onclick }, label) as HTMLButtonElement;
}

export function productPill(status: ProductStatus): HTMLElement {
  return el('span', { class: `status-pill product-${status}` }, el('span', { class: 'dot', 'aria-hidden': 'true' }), productStatusLabel[status]);
}

function skeletons(): HTMLElement {
  return el('div', { 'aria-busy': 'true' }, el('div', { class: 'skeleton' }), el('div', { class: 'skeleton' }), el('div', { class: 'skeleton' }));
}

function flashNotice(f: Flash): HTMLElement {
  const node = notice(f.kind, f.title, f.text);
  node.setAttribute('tabindex', '-1');
  return node;
}

// ---------------------------------------------------------------------------------------------------------
// List /admin/artikel

export async function showProductList(ctx: ProductsContext, options: { orderMode?: boolean; message?: Flash } = {}): Promise<void> {
  ctx.show(
    el('section', { class: 'products' }, el('div', { class: 'head-row' }, el('h1', {}, productText.title)), el('p', { class: 'muted lead' }, productText.lead), skeletons()),
  );
  await guarded(ctx, async () => {
    const result = await listProducts(ctx.token);
    if (!result.ok) {
      ctx.show(
        el(
          'section',
          { class: 'products' },
          el('div', { class: 'head-row' }, el('h1', {}, productText.title)),
          el('p', { class: 'muted lead' }, productText.lead),
          notice('error', productText.loadErrorList, productText.loadErrorText, el('br'), button(productText.reload, 'secondary', () => void showProductList(ctx, options))),
        ),
      );
      return;
    }
    listPage(ctx, result.data, options);
  });
}

function listPage(ctx: ProductsContext, data: ProductList, options: { orderMode?: boolean; message?: Flash }): void {
  let mode: 'view' | 'order' = options.orderMode && data.products.length > 1 ? 'order' : 'view';
  let products = [...data.products];
  let saving = false;
  const notices: Flash[] = [];
  if (flash) notices.push(flash);
  if (options.message) notices.push(options.message);
  flash = undefined;
  let staleNode: HTMLElement | null = catalogStale(data) ? staleNotice() : null;

  const live = el('p', { class: 'visually-hidden', role: 'status' });
  const section = el('section', { class: 'products', 'aria-labelledby': 'h-items' });

  function staleNotice(): HTMLElement {
    const again = button(productText.republish, 'secondary', () => {
      again.setAttribute('disabled', '');
      void guarded(ctx, async () => {
        const result = await republishCatalog(ctx.token);
        if (result.ok && result.data.publish.ok) {
          staleNode = notice('neutral', productText.republished);
        } else {
          staleNode = notice('error', productText.staleTitle, productText.republishFailed, el('br'), button(productText.republish, 'secondary', () => again.click()));
          again.removeAttribute('disabled');
        }
        render();
      });
    });
    return notice('error', productText.staleTitle, productText.staleText, el('br'), again);
  }

  function move(index: number, delta: -1 | 1): void {
    const product = products[index];
    products = moveItem(products, index, delta);
    const to = index + delta;
    render();
    live.textContent = positionAnnouncement(product.name.de, to, products.length);
    // Focus stays on the button of the moved row; at the edge that button is disabled, so take the other one.
    const atEdge = (delta === -1 && to === 0) || (delta === 1 && to === products.length - 1);
    const id = `mv-${(delta === -1) !== atEdge ? 'up' : 'down'}-${product.slug}`;
    (section.querySelector(`#${id}`) as HTMLElement | null)?.focus();
  }

  async function save(): Promise<void> {
    if (saving) return;
    if (sameOrder(products, data.products)) {
      mode = 'view';
      render();
      return;
    }
    saving = true;
    render();
    await guarded(ctx, async () => {
      const result = await saveOrder(ctx.token, orderItems(products));
      saving = false;
      if (result.ok) {
        flash = { kind: 'neutral', title: productText.reorderSaved };
        await showProductList(ctx);
        return;
      }
      if (result.status === 409) {
        await showProductList(ctx, { orderMode: true, message: { kind: 'error', title: productText.reorderConflict } });
        return;
      }
      notices.splice(0, notices.length, { kind: 'error', title: productText.reorderFailed });
      render();
    });
  }

  function head(): HTMLElement {
    const actions: Child[] =
      mode === 'order'
        ? [
            button(productText.reorderCancel, 'secondary', () => {
              products = [...data.products];
              mode = 'view';
              live.textContent = '';
              render();
            }),
            button(saving ? productText.saving : productText.reorderSave, 'primary', () => void save(), { disabled: saving }),
          ]
        : products.length > 1
          ? [
              button(productText.reorder, 'secondary', () => {
                mode = 'order';
                notices.length = 0;
                render();
              }),
            ]
          : [];
    return el('div', { class: 'head-row' }, el('h1', { id: 'h-items', tabindex: '-1' }, productText.title), el('div', { class: 'head-actions' }, ...actions));
  }

  function row(product: StoredProduct, index: number): HTMLElement {
    const r = productRow(product, index);
    const note = mode === 'order' ? movedNote(product.slug, index, data.products) : '';
    const classes = [r.hidden ? 'hidden-row' : '', note ? 'moved' : ''].filter(Boolean).join(' ');
    const thumb = r.thumb
      ? el('img', { class: 'thumb', src: r.thumb, alt: '', width: '56', height: '44', loading: 'lazy', decoding: 'async' })
      : el('span', { class: 'thumb none', 'aria-hidden': 'true' });
    return el(
      'tr',
      { class: classes || undefined },
      el('td', { class: 'pos' }, r.position),
      el('td', { class: 'thumb-cell' }, thumb),
      el(
        'td',
        { class: 'item' },
        mode === 'order' ? el('span', { class: 'name' }, r.nameDe) : link(r.href, ctx.navigate, { class: 'name' }, r.nameDe),
        el('span', { class: 'en', lang: 'en' }, r.nameEn),
        note ? el('span', { class: 'moved-note' }, note) : null,
      ),
      el('td', { class: 'r price' }, r.price),
      el('td', { class: 'state' }, productPill(r.status), r.check ? el('span', { class: 'due' }, r.check) : null),
      el('td', { class: 'hide-m muted changed' }, r.changed),
      mode === 'order'
        ? el(
            'td',
            { class: 'move' },
            el(
              'span',
              { class: 'reorder' },
              el('button', { type: 'button', class: 'icon-btn', id: `mv-up-${r.slug}`, 'aria-label': moveLabel(r.nameDe, -1), disabled: index === 0 || saving, onclick: () => move(index, -1) }, '↑'),
              el(
                'button',
                { type: 'button', class: 'icon-btn', id: `mv-down-${r.slug}`, 'aria-label': moveLabel(r.nameDe, 1), disabled: index === products.length - 1 || saving, onclick: () => move(index, 1) },
                '↓',
              ),
            ),
          )
        : null,
    );
  }

  function render(): void {
    const table =
      products.length === 0
        ? el('div', { class: 'empty' }, el('p', { class: 'empty-title' }, productText.empty))
        : el(
            'table',
            { class: `items${mode === 'order' ? ' ordering' : ''}` },
            el(
              'thead',
              {},
              el(
                'tr',
                {},
                ...productText.columns.map((c, i) => el('th', { class: i === 3 ? 'r' : i === 5 ? 'hide-m' : undefined }, c)),
                mode === 'order' ? el('th', {}, el('span', { class: 'visually-hidden' }, productText.moveColumn)) : null,
              ),
            ),
            el('tbody', {}, ...products.map(row)),
          );
    fill(
      section,
      head(),
      mode === 'view' ? el('p', { class: 'muted lead' }, productText.lead) : null,
      ...notices.map(flashNotice),
      staleNode,
      mode === 'order' ? notice('neutral', productText.reorderHintTitle, productText.reorderHint) : null,
      live,
      table,
      products.length > 0 && mode === 'view' ? el('p', { class: 'small muted' }, listSummary(products)) : null,
      data.deleted.length > 0
        ? el(
            'section',
            { class: 'deleted', 'aria-labelledby': 'h-deleted' },
            el('h2', { id: 'h-deleted' }, productText.deletedTitle),
            el('p', { class: 'small muted' }, productText.deletedLead),
            el('ul', { class: 'deleted-list' }, ...data.deleted.map((d) => el('li', { class: 'small' }, deletedLine(d, ctx.me)))),
          )
        : null,
    );
  }

  render();
  ctx.show(section);
  // After a delete or a saved order: focus on the notice (EXPERIENCE «Barrierefreiheit Artikel»).
  if (notices.length > 0) (section.querySelector('.notice') as HTMLElement | null)?.focus();
}

// ---------------------------------------------------------------------------------------------------------
// Editor /admin/artikel/<slug>

export async function showProductEditor(ctx: ProductsContext, slug: string): Promise<void> {
  const back = () => el('p', { class: 'back' }, link(PRODUCTS_PATH, ctx.navigate, { class: 'small' }, productText.back));
  ctx.show(el('section', { class: 'editor' }, back(), el('h1', { class: 'visually-hidden' }, productText.title), skeletons()));
  await guarded(ctx, async () => {
    const [result, history] = await Promise.all([getProduct(ctx.token, slug), productHistory(ctx.token, slug)]);
    if (!result.ok && result.status === 404) {
      ctx.show(messageView(productText.notFound, undefined, back()));
      return;
    }
    if (!result.ok) {
      ctx.show(
        el(
          'section',
          { class: 'editor' },
          back(),
          el('h1', {}, productText.title),
          notice('error', productText.loadErrorProduct, productText.loadErrorText, el('br'), button(productText.reload, 'secondary', () => void showProductEditor(ctx, slug))),
        ),
      );
      return;
    }
    const product = result.data.product;
    editorPage(ctx, product, versionFromEtag(result.etag, product.version), history);
  });
}

type TextField = 'name' | 'short' | 'description';

function editorPage(ctx: ProductsContext, initial: StoredProduct, initialVersion: number, history: ApiResult<{ entries: ProductLogEntry[] }>): void {
  const slug = initial.slug;
  let saved = initial;
  let version = initialVersion;
  let state: SaveState = 'clean';
  let savedAt: Date | undefined;
  let blocked: 'conflict' | 'gone' | undefined;
  let errors: FieldError[] = [];
  const errorValues = new Map<string, string>();
  const top = new Map<string, HTMLElement>();

  // --- Fields ---------------------------------------------------------------------------------------------
  const fields = new Map<string, HTMLElement>();
  const errSpans = new Map<string, HTMLElement>();
  const errSpan = (id: string) => {
    const span = el('span', { class: 'field-error', id: `${id}-err` });
    errSpans.set(id, span);
    return span;
  };

  const priceInput = el('input', {
    id: 'f-price',
    name: 'price',
    inputmode: 'decimal',
    autocomplete: 'off',
    'aria-describedby': 'f-price-err f-price-hint f-price-change',
  }) as HTMLInputElement;
  fields.set('f-price', priceInput);
  const priceBox = el('div', { class: 'prefix' }, el('span', {}, productText.currency), priceInput);
  const priceChange = el('span', { class: 'hint', id: 'f-price-change' });

  const radios = new Map<ProductStatus, HTMLInputElement>();
  const radioLabels = new Map<ProductStatus, HTMLElement>();
  const radioTexts = new Map<ProductStatus, HTMLElement>();
  for (const status of productStatuses) {
    const input = el('input', { type: 'radio', name: 'status', id: `f-status-${status}`, value: status }) as HTMLInputElement;
    const text = el('span', { class: 'muted' });
    radios.set(status, input);
    radioTexts.set(status, text);
    radioLabels.set(status, el('label', { class: 'radio', for: `f-status-${status}` }, input, el('span', {}, productStatusLabel[status], text)));
  }
  fields.set('f-status-visible', radios.get('visible')!);
  const statusChange = el('p', { class: 'small status-change', 'aria-live': 'polite' });

  const texts = new Map<string, HTMLInputElement | HTMLTextAreaElement>();
  const counters = new Map<string, HTMLElement>();
  const textField = (field: TextField, lang: 'de' | 'en'): HTMLElement => {
    const id = fieldId(`${field}.${lang}`);
    const hintId = field === 'short' ? `${id}-hint` : field === 'description' ? `${id}-hint` : undefined;
    const describedBy = [`${id}-err`, hintId, field === 'short' ? `${id}-count` : undefined].filter(Boolean).join(' ');
    const attrs = { id, name: `${field}-${lang}`, lang: lang === 'en' ? 'en' : undefined, 'aria-describedby': describedBy };
    const input =
      field === 'name'
        ? (el('input', { ...attrs, autocomplete: 'off' }) as HTMLInputElement)
        : (el('textarea', { ...attrs, rows: field === 'short' ? '2' : '8', class: field === 'description' ? 'tall' : undefined }) as HTMLTextAreaElement);
    texts.set(`${field}.${lang}`, input);
    fields.set(id, input);
    const label = `${{ name: productText.name, short: productText.short, description: productText.description }[field]} ${lang === 'de' ? productText.german : productText.english}`;
    const counter = field === 'short' ? el('span', { class: 'count', id: `${id}-count` }) : null;
    if (counter) counters.set(`${field}.${lang}`, counter);
    return el(
      'div',
      { class: 'field' },
      el('label', { for: id }, label),
      input,
      errSpan(id),
      field === 'short' ? el('span', { class: 'hint', id: hintId }, productText.shortHint) : null,
      field === 'description' ? el('span', { class: 'hint', id: hintId }, productText.descriptionHint) : null,
      counter,
    );
  };

  const renderingBoxes: HTMLInputElement[] = [];
  const renderingTags: HTMLElement[] = [];
  const slots = initial.images.map((image, i) => {
    const id = `f-img-${i}-rendering`;
    const box = el('input', { type: 'checkbox', id, 'aria-describedby': `${id}-err` }) as HTMLInputElement;
    renderingBoxes.push(box);
    fields.set(id, box);
    const tag = el('span', { class: 'status-pill product-hidden tag' }, productText.renderingTag);
    renderingTags.push(tag);
    const slot = el(
      'div',
      { class: 'slot', id: `f-img-${i}`, tabindex: '-1' },
      el('div', { class: 'slot-title' }, el('span', { class: 'label' }, i === 0 ? productText.mainImage : `Bild ${i + 1}`), tag),
      el('div', { class: 'preview' }, el('img', { src: smallImageUrl(slug, image), alt: image.alt.de, width: String(image.width), height: String(image.height), decoding: 'async' })),
      el(
        'dl',
        { class: 'alts' },
        el('dt', {}, productText.altDe),
        el('dd', {}, image.alt.de),
        el('dt', {}, productText.altEn),
        el('dd', { lang: 'en' }, image.alt.en),
      ),
      el('label', { class: 'check', for: id }, box, el('span', {}, productText.rendering)),
      errSpan(id),
      errSpan(`f-img-${i}`),
    );
    fields.set(`f-img-${i}`, slot);
    return slot;
  });
  const hintsSlot = el('div', { class: 'hints' });

  // --- Read and write the form ----------------------------------------------------------------------------
  const checkedStatus = (): ProductStatus => productStatuses.find((s) => radios.get(s)!.checked) ?? saved.status;
  const value = (key: string) => texts.get(key)!.value;
  const readForm = (): ProductForm => ({
    status: checkedStatus(),
    price: priceInput.value,
    name: { de: value('name.de'), en: value('name.en') },
    short: { de: value('short.de'), en: value('short.en') },
    description: { de: value('description.de'), en: value('description.en') },
    rendering: renderingBoxes.map((b) => b.checked),
  });
  const setForm = (form: ProductForm) => {
    priceInput.value = form.price;
    for (const s of productStatuses) radios.get(s)!.checked = s === form.status;
    for (const field of ['name', 'short', 'description'] as const) {
      for (const lang of ['de', 'en'] as const) texts.get(`${field}.${lang}`)!.value = form[field][lang];
    }
    renderingBoxes.forEach((b, i) => (b.checked = form.rendering[i] ?? false));
  };
  const dirty = () => !sameForm(readForm(), formFromProduct(saved));

  // --- Head, notices, error summary -----------------------------------------------------------------------
  const h1 = el('h1', { id: 'h-ed', tabindex: '-1' });
  const headExtra = el('span', { class: 'head-extra' });
  const renderHead = () => {
    h1.textContent = saved.name.de;
    fill(
      headExtra,
      productPill(saved.status),
      saved.status !== 'hidden' ? el('a', { class: 'small', href: shopPath(slug), target: '_blank', rel: 'noopener' }, productText.viewInShop) : null,
    );
  };
  const topSlot = el('div', { class: 'editor-notices' });
  const setTop = (key: string, node: HTMLElement | null) => {
    if (node) top.set(key, node);
    else top.delete(key);
    fill(topSlot, ...top.values());
  };
  const summarySlot = el('div', {});

  // --- Save bar -------------------------------------------------------------------------------------------
  const stateLine = el('p', { class: 'save-state', role: 'status' });
  const reason = el('span', { class: 'visually-hidden', id: 'save-why' });
  const discardButton = button(productText.discard, 'secondary', () => discard());
  const primary = button(productText.publish, 'primary', () => void save(), { 'aria-describedby': 'save-why' });
  const saveBar = el(
    'div',
    { class: 'save-bar' },
    el('div', { class: 'wrap' }, el('div', { class: 'save-left' }, stateLine, reason), el('div', { class: 'buttons' }, discardButton, primary)),
  );

  function renderBar(): void {
    const form = readForm();
    const changed = dirty();
    const shown: SaveState = blocked ? 'failed' : state;
    stateLine.className = `save-state ${shown === 'dirty' ? 'dirty' : shown === 'saved' ? 'saved' : shown === 'failed' ? 'failed' : ''}`.trim();
    fill(
      stateLine,
      el('span', { class: 'dot', 'aria-hidden': 'true' }),
      saveStateText(shown, saved.status, savedAt),
      shown === 'saved' && saved.status !== 'hidden' ? ' · ' : null,
      shown === 'saved' && saved.status !== 'hidden' ? el('a', { href: shopPath(slug), target: '_blank', rel: 'noopener' }, productText.view) : null,
    );
    const disabled = state === 'saving' || !!blocked || !changed;
    primary.textContent = state === 'saving' ? productText.saving : saveButtonLabel(form.status);
    if (disabled) primary.setAttribute('aria-disabled', 'true');
    else primary.removeAttribute('aria-disabled');
    reason.textContent = !changed && !blocked && state !== 'saving' ? productText.noChangesReason : '';
    if (changed && state !== 'saving') discardButton.removeAttribute('hidden');
    else discardButton.setAttribute('hidden', '');
  }

  // --- Hints that follow the fields -----------------------------------------------------------------------
  function renderHints(): void {
    const form = readForm();
    for (const s of productStatuses) {
      radioTexts.get(s)!.textContent = statusOptionText(s, form.price);
      radioLabels.get(s)!.classList.toggle('on', s === form.status);
    }
    statusChange.textContent = statusChangeHint(saved.status, form.status);
    const price = parsePrice(form.price);
    priceChange.textContent = price.ok && price.value !== null && price.value !== saved.price && saved.price !== null ? productText.priceChanged : '';
    renderingTags.forEach((tag, i) => (renderingBoxes[i].checked ? tag.removeAttribute('hidden') : tag.setAttribute('hidden', '')));
    for (const [key, counter] of counters) {
      const length = texts.get(key)!.value.trim().length;
      counter.textContent = `${length} / ${LIMITS.short}`;
      counter.classList.toggle('over', length > LIMITS.short);
    }
    const candidate = {
      status: 'visible' as const,
      price: null,
      name: form.name,
      short: form.short,
      description: { de: [form.description.de], en: [form.description.en] },
      images: saved.images.map((image, i) => ({ alt: image.alt, rendering: form.rendering[i] })),
    };
    fill(hintsSlot, ...wwwHints(candidate).map((h) => notice('neutral', h.title, h.text)));
  }

  function update(): void {
    if (state !== 'saving' && !blocked) {
      if (dirty()) state = state === 'failed' ? 'failed' : 'dirty';
      else state = savedAt ? 'saved' : 'clean';
    }
    renderHints();
    renderBar();
  }

  // --- Errors ---------------------------------------------------------------------------------------------
  const fieldValue = (path: string): string => {
    const node = fields.get(fieldId(path));
    if (!node) return '';
    return node instanceof HTMLInputElement && node.type === 'checkbox' ? String(node.checked) : ((node as HTMLInputElement).value ?? '');
  };

  function markErrors(): void {
    for (const node of fields.values()) node.removeAttribute('aria-invalid');
    for (const span of errSpans.values()) span.textContent = '';
    priceBox.classList.remove('invalid');
    radioLabels.get('visible')!.classList.remove('invalid');
    for (const e of errors) {
      const id = fieldId(e.path);
      const node = fields.get(id);
      if (node && !node.classList.contains('slot')) node.setAttribute('aria-invalid', 'true');
      if (node?.classList.contains('slot')) node.classList.add('invalid');
      const span = errSpans.get(id);
      if (span) span.textContent = span.textContent ? `${span.textContent} ${e.message}` : e.message;
      if (e.path === 'price') {
        priceBox.classList.add('invalid');
        if (e.kind === 'product_not_listable') {
          radios.get('visible')!.setAttribute('aria-invalid', 'true');
          radioLabels.get('visible')!.classList.add('invalid');
        }
      }
    }
    for (const slot of slots) if (!errors.some((e) => fieldId(e.path) === slot.id)) slot.classList.remove('invalid');
  }

  function renderSummary(focus: boolean): void {
    if (errors.length === 0) {
      fill(summarySlot);
      return;
    }
    const box = el(
      'div',
      { class: 'err-summary', role: 'alert', tabindex: '-1' },
      el('h2', {}, errorSummaryTitle(errors.length)),
      el(
        'ul',
        {},
        ...errors.map((e) => {
          const id = fieldId(e.path);
          return el(
            'li',
            {},
            el(
              'a',
              {
                href: `#${id}`,
                onclick: (event: Event) => {
                  event.preventDefault();
                  (fields.get(id) ?? fields.get('f-price'))?.focus();
                },
              },
              `${e.label}: ${e.message}`,
            ),
          );
        }),
      ),
    );
    fill(summarySlot, box);
    if (focus) box.focus();
  }

  function showErrors(list: FieldError[], focus = true): void {
    errors = list;
    errorValues.clear();
    for (const e of list) errorValues.set(e.path, fieldValue(e.path));
    markErrors();
    renderSummary(focus);
  }

  /** After leaving a marked field: check it again (EXPERIENCE «danach beim Verlassen jedes markierten Felds»). */
  function recheck(id: string): void {
    const marked = errors.filter((e) => fieldId(e.path) === id);
    if (marked.length === 0) return;
    const check = checkForm(readForm(), saved);
    const now = check.ok ? [] : check.errors.filter((e) => fieldId(e.path) === id);
    const kept = marked.filter((e) => {
      if (now.some((n) => n.path === e.path)) return false;
      // www-only blockers (PLATZHALTER, rendering) are known to the API only: kept until the value changes.
      const serverOnly = e.kind === 'product_not_listable' && e.path !== 'price';
      return serverOnly && fieldValue(e.path) === errorValues.get(e.path);
    });
    errors = [...errors.filter((e) => fieldId(e.path) !== id), ...now, ...kept];
    markErrors();
    renderSummary(false);
  }

  // --- Actions --------------------------------------------------------------------------------------------
  function discard(): void {
    setForm(formFromProduct(saved));
    errors = [];
    markErrors();
    renderSummary(false);
    setTop('failed', null);
    setTop('restored', null);
    state = savedAt ? 'saved' : 'clean';
    update();
  }

  function sessionExpired(): void {
    sessionStorage.setItem(DRAFT_KEY, draftText(slug, version, readForm()));
    state = 'failed';
    setTop(
      'session',
      notice(
        'error',
        productText.sessionTitle,
        productText.sessionText,
        el('br'),
        button(productText.sessionButton, 'primary', () => {
          leaveProducts();
          ctx.login();
        }),
      ),
    );
    update();
  }

  function conflictNotice(): HTMLElement {
    return notice(
      'error',
      productText.conflictTitle,
      productText.conflictText,
      el('br'),
      button(productText.conflictReload, 'secondary', () => {
        leaveProducts();
        void showProductEditor(ctx, slug);
      }),
    );
  }

  function goneNotice(): HTMLElement {
    return notice('error', productText.goneTitle, productText.goneText, el('br'), link(PRODUCTS_PATH, ctx.navigate, { class: 'btn btn-secondary' }, productText.back));
  }

  function staleNotice(): HTMLElement {
    const again = button(productText.republish, 'secondary', () => {
      again.setAttribute('disabled', '');
      void republish();
    });
    return notice('error', productText.staleTitle, productText.staleText, el('br'), again);
  }

  async function republish(): Promise<void> {
    try {
      const result = await republishCatalog(ctx.token);
      if (result.ok && result.data.publish.ok) setTop('stale', notice('neutral', productText.republished));
      else setTop('stale', notice('error', productText.staleTitle, productText.republishFailed, el('br'), button(productText.republish, 'secondary', () => void republish())));
    } catch (error) {
      if (error instanceof Unauthorized) sessionExpired();
      else throw error;
    }
  }

  async function save(): Promise<void> {
    if (primary.getAttribute('aria-disabled') === 'true') return;
    const sent = readForm();
    const check = checkForm(sent, saved);
    if (!check.ok) {
      showErrors(check.errors);
      return;
    }
    showErrors([], false);
    for (const key of ['failed', 'session', 'restored', 'stale', 'leave']) setTop(key, null);
    state = 'saving';
    renderBar();
    let result: Awaited<ReturnType<typeof updateProduct>>;
    try {
      result = await updateProduct(ctx.token, slug, version, check.body);
    } catch (error) {
      if (error instanceof Unauthorized) {
        sessionExpired();
        return;
      }
      throw error;
    }
    if (result.ok) {
      saved = result.data.product;
      version = versionFromEtag(result.etag, saved.version);
      savedAt = new Date();
      sessionStorage.removeItem(DRAFT_KEY);
      // Changes made while saving count as new changes; otherwise show the stored values («39.50», trimmed).
      if (sameForm(readForm(), sent)) setForm(formFromProduct(saved));
      state = 'saved';
      renderHead();
      if (!result.data.publish.ok) setTop('stale', staleNotice());
      update();
      void loadLog();
      return;
    }
    const code = result.error?.code ?? result.code;
    if (result.status === 400 && (code === 'invalid_product' || code === 'product_not_listable') && result.error?.fields?.length) {
      state = 'dirty';
      showErrors(fieldErrors(result.error.fields, code as ProductErrorKind, check.body));
    } else if (result.status === 409) {
      blocked = 'conflict';
      setTop('conflict', conflictNotice());
    } else if (result.status === 404) {
      blocked = 'gone';
      setTop('gone', goneNotice());
    } else {
      state = 'failed';
      setTop('failed', notice('error', productText.saveFailedTitle, result.status === 400 ? productText.rejectedText : productText.saveFailedText));
    }
    update();
    (topSlot.querySelector('.notice') as HTMLElement | null)?.focus();
  }

  // --- Delete ---------------------------------------------------------------------------------------------
  const deleteArea = el('div', { class: 'delete-area' });
  function showDeleteButton(focus = false): void {
    const start = button(productText.deleteButton, 'danger', () => showDeleteConfirm());
    fill(deleteArea, el('p', { class: 'small muted' }, productText.deleteHint), start);
    if (focus) start.focus();
  }
  function showDeleteConfirm(): void {
    const c = deleteConfirm(saved);
    const question = el('p', { id: 'del-t', tabindex: '-1' }, el('b', {}, c.title), el('br'), el('span', { class: 'small' }, c.text));
    const failure = el('p', { class: 'field-error', role: 'alert' });
    const no = button(productText.deleteNo, 'secondary', () => showDeleteButton(true));
    const yes = button(productText.deleteYes, 'danger', () => {
      yes.setAttribute('disabled', '');
      no.setAttribute('disabled', '');
      void guarded(ctx, async () => {
        const result = await deleteProduct(ctx.token, slug, version);
        if (result.ok) {
          const done = deletedNotice(saved.name.de);
          flash = { kind: 'neutral', title: done.title, text: done.text };
          sessionStorage.removeItem(DRAFT_KEY);
          leaveProducts();
          ctx.navigate(PRODUCTS_PATH);
          return;
        }
        if (result.status === 409) {
          blocked = 'conflict';
          setTop('conflict', conflictNotice());
          showDeleteButton();
          update();
        } else if (result.status === 404) {
          blocked = 'gone';
          setTop('gone', goneNotice());
          showDeleteButton();
          update();
        } else {
          failure.textContent = productText.deleteFailed;
          yes.removeAttribute('disabled');
          no.removeAttribute('disabled');
        }
      });
    });
    fill(deleteArea, el('div', { class: 'confirm danger', role: 'group', 'aria-labelledby': 'del-t' }, question, el('div', { class: 'buttons' }, yes, no), failure));
    question.focus();
  }

  // --- Change log -----------------------------------------------------------------------------------------
  const logList = el('div', { class: 'log' });
  function renderLog(entries: ApiResult<{ entries: ProductLogEntry[] }>): void {
    if (!entries.ok) {
      fill(logList, el('p', { class: 'small muted' }, productText.logError));
      return;
    }
    if (entries.data.entries.length === 0) {
      fill(logList, el('p', { class: 'small muted' }, productText.logEmpty));
      return;
    }
    fill(
      logList,
      el(
        'ul',
        { class: 'product-log' },
        ...entries.data.entries.map((entry) => {
          const line = logLine(entry, ctx.me);
          return el('li', {}, el('span', { class: 'mono when' }, line.when), el('span', { class: 'who' }, line.who), el('span', { class: 'what' }, line.what));
        }),
      ),
    );
  }
  async function loadLog(): Promise<void> {
    try {
      renderLog(await productHistory(ctx.token, slug));
    } catch (error) {
      if (!(error instanceof Unauthorized)) throw error;
    }
  }

  // --- Leave guard ----------------------------------------------------------------------------------------
  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    if (!dirty()) return;
    event.preventDefault();
    event.returnValue = '';
  };
  window.addEventListener('beforeunload', onBeforeUnload);

  editor = {
    dirty,
    confirmLeave(path, proceed) {
      const before = document.activeElement as HTMLElement | null;
      const question = el('p', { id: 'leave-t', tabindex: '-1' }, el('b', {}, productText.leaveTitle), el('br'), el('span', { class: 'small' }, leaveText(path)));
      setTop(
        'leave',
        el(
          'div',
          { class: 'confirm', role: 'group', 'aria-labelledby': 'leave-t' },
          question,
          el(
            'div',
            { class: 'buttons' },
            button(productText.leaveStay, 'primary', () => {
              setTop('leave', null);
              before?.focus();
            }),
            button(productText.leaveGo, 'secondary', () => {
              setTop('leave', null);
              leaveProducts();
              proceed();
            }),
          ),
        ),
      );
      window.scrollTo(0, 0);
      question.focus();
    },
    dispose() {
      window.removeEventListener('beforeunload', onBeforeUnload);
    },
  };

  // --- Assemble -------------------------------------------------------------------------------------------
  const statusCard = el(
    'div',
    { class: 'card stack', 'aria-labelledby': 'h-st' },
    el('h2', { id: 'h-st' }, productText.sectionStatus),
    el(
      'div',
      { class: 'field' },
      el('label', { for: 'f-price' }, productText.price),
      priceBox,
      errSpan('f-price'),
      el('span', { class: 'hint', id: 'f-price-hint' }, productText.priceHint),
      priceChange,
    ),
    el('fieldset', { 'aria-describedby': 'f-status-hint' }, el('legend', {}, productText.statusLegend), ...productStatuses.map((s) => radioLabels.get(s)!)),
    el('p', { class: 'small muted', id: 'f-status-hint' }, productText.statusHint),
    statusChange,
    el('hr', { class: 'sep' }),
    el(
      'div',
      { class: 'field' },
      el('span', { class: 'label' }, productText.address),
      el('span', { class: 'slug' }, 'digitaluniverse.ch/de/shop/', el('b', {}, slug), '/'),
      el('span', { class: 'hint' }, productText.addressHint),
    ),
  );
  const deleteCard = el('div', { class: 'card stack', 'aria-labelledby': 'h-del' }, el('h2', { id: 'h-del', class: 'h-small' }, productText.sectionDelete), deleteArea);
  const imagesCard = el(
    'div',
    { class: 'card stack', id: 'f-images', tabindex: '-1', 'aria-labelledby': 'h-img' },
    el('div', {}, el('h2', { id: 'h-img' }, productText.sectionImages), el('p', { class: 'small muted' }, productText.imagesLead)),
    el('div', { class: 'slots' }, ...slots),
    hintsSlot,
  );
  const pair = (field: TextField) => [
    el('p', { class: 'pair-title' }, { name: productText.name, short: productText.short, description: productText.description }[field]),
    el('div', { class: 'pair' }, textField(field, 'de'), textField(field, 'en')),
  ];
  const textsCard = el(
    'div',
    { class: 'card stack', 'aria-labelledby': 'h-txt' },
    el('h2', { id: 'h-txt' }, productText.sectionTexts),
    el('div', { class: 'pair-head', 'aria-hidden': 'true' }, el('span', { class: 'label' }, productText.german), el('span', { class: 'label' }, productText.english)),
    ...pair('name'),
    ...pair('short'),
    ...pair('description'),
  );
  const logCard = el('div', { class: 'card stack', 'aria-labelledby': 'h-log' }, el('h2', { id: 'h-log' }, productText.sectionLog), logList);

  // Saved values, or the changes kept over a new login (EXPERIENCE «Sitzung abgelaufen»).
  const rawDraft = sessionStorage.getItem(DRAFT_KEY);
  const draft = parseProductDraft(rawDraft, slug, version, saved.images.length);
  if (rawDraft && rawDraft.includes(`"slug":${JSON.stringify(slug)}`)) sessionStorage.removeItem(DRAFT_KEY);
  setForm(draft ?? formFromProduct(saved));
  if (draft) setTop('restored', notice('neutral', productText.restored));

  for (const node of [priceInput, ...texts.values(), ...radios.values(), ...renderingBoxes]) {
    node.addEventListener('input', () => update());
    node.addEventListener('change', () => update());
  }
  for (const [id, node] of fields) node.addEventListener('blur', () => recheck(id));
  priceInput.addEventListener('blur', () => {
    const price = parsePrice(priceInput.value);
    if (price.ok && price.value !== null && priceInput.value !== priceInputText(price.value)) {
      priceInput.value = priceInputText(price.value);
      update();
    }
  });

  renderHead();
  showDeleteButton();
  renderLog(history);
  update();

  ctx.show(
    el(
      'section',
      { class: 'editor', 'aria-labelledby': 'h-ed' },
      el('p', { class: 'back' }, link(PRODUCTS_PATH, ctx.navigate, { class: 'small' }, productText.back)),
      el('div', { class: 'head-row editor-head' }, h1, headExtra),
      topSlot,
      summarySlot,
      el('div', { class: 'detail product-detail' }, el('div', { class: 'editor-main' }, imagesCard, textsCard, logCard), el('aside', { class: 'editor-aside' }, statusCard, deleteCard)),
      saveBar,
    ),
  );
}
