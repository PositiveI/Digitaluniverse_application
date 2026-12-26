// Page «Artikel» of the admin (Stories 2.4 and 2.5, EXPERIENCE «Artikel», mockup artikel.html): list with order
// mode, «+ Artikel anlegen» and the section «Gelöscht»; editor with status, price, shipping (Story 2.6), texts DE/EN, three image
// slots (upload straight to S3 with a presigned POST, replace, remove, order, alt texts, 3D checkbox), change
// log, delete with inline confirmation, save bar; /admin/artikel/neu creates a hidden draft. Saving publishes
// at once (status «Ausgeblendet» is the draft). Every node comes from el(); product texts only ever as text
// nodes or input values (AD-21).
import type { ProductStatus, StoredProduct, UploadType } from '../../../../shared/src/products.ts';
import { groupsOf, LIMITS, MAX_IMAGES, NEW_PRODUCT_SLUG, productStatuses, SLUG_MAX } from '../../../../shared/src/products.ts';
import { groupOptionLabel, type AdminGroup } from '../../admin-groups';
import { listGroups } from './groups-api';
import {
  catalogStale,
  checkForm,
  checkImageFile,
  deleteConfirm,
  deletedLine,
  deletedNotice,
  DRAFT_KEY,
  draftText,
  emptyForm,
  errorSummaryTitle,
  fieldId,
  formFieldErrors,
  formFromProduct,
  imageSaveBlock,
  imageText,
  leaveText,
  logLine,
  moveItem,
  moveLabel,
  movedNote,
  NEW_PRODUCT_PATH,
  orderItems,
  parsePrice,
  parseProductDraft,
  parseShipping,
  priceInputText,
  positionAnnouncement,
  productPath,
  productRow,
  PRODUCTS_PATH,
  productStatusLabel,
  productText,
  listSummary,
  replacesFor,
  sameForm,
  sameOrder,
  saveButtonLabel,
  saveStateText,
  shopPath,
  slotTitle,
  slugFromName,
  slugText,
  smallImageUrl,
  statusChangeHint,
  statusOptionText,
  wwwHints,
  type AdminUser,
  type FieldError,
  type FormImage,
  type ProductErrorKind,
  type ProductForm,
  type ProductList,
  type ProductLogEntry,
  type SaveState,
} from '../../admin';
import { Unauthorized, type ApiResult } from './api';
import { resizeImage, type ResizedImage } from './image-resize';
import {
  createProduct,
  deleteProduct,
  getProduct,
  listProducts,
  productHistory,
  republishCatalog,
  requestImageUpload,
  saveOrder,
  updateProduct,
  uploadVariant,
  versionFromEtag,
} from './products-api';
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
  /** Replaces the address without a new history entry (/admin/artikel/neu → /admin/artikel/<slug>). */
  replacePath(path: string): void;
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
        : [
            products.length > 1
              ? button(productText.reorder, 'secondary', () => {
                  mode = 'order';
                  notices.length = 0;
                  render();
                })
              : null,
            products.length > 0 ? link(NEW_PRODUCT_PATH, ctx.navigate, { class: 'btn btn-primary' }, productText.create) : null,
          ];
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
      el('td', { class: 'r price shipping' }, r.shipping),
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
        ? el(
            'div',
            { class: 'empty' },
            el('p', { class: 'empty-title' }, productText.empty),
            el('p', { class: 'muted' }, productText.emptyText),
            link(NEW_PRODUCT_PATH, ctx.navigate, { class: 'btn btn-primary' }, productText.create),
          )
        : el(
            'table',
            { class: `items${mode === 'order' ? ' ordering' : ''}` },
            el(
              'thead',
              {},
              el(
                'tr',
                {},
                ...productText.columns.map((c, i) => el('th', { class: i === 3 || i === 4 ? 'r' : i === 6 ? 'hide-m' : undefined }, c)),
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
// Editor /admin/artikel/<slug> and /admin/artikel/neu

const EMPTY_LOG: ApiResult<{ entries: ProductLogEntry[] }> = { ok: true, status: 200, data: { entries: [] } };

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

/** /admin/artikel/neu (Flow 6): empty form, status «Ausgeblendet», images after the first save. */
export function showNewProduct(ctx: ProductsContext): void {
  editorPage(ctx, undefined, 0, EMPTY_LOG);
}

type TextField = 'name' | 'short' | 'description';

interface EditorOptions {
  /** Just created: «Gespeichert um …», focus on the heading (Flow 6 step 3). */
  readonly created?: { readonly publishOk: boolean };
}

let slotKeys = 0;
const newSlotKey = () => `up-${Date.now().toString(36)}-${(slotKeys += 1)}`;

function editorPage(ctx: ProductsContext, initial: StoredProduct | undefined, initialVersion: number, history: ApiResult<{ entries: ProductLogEntry[] }>, options: EditorOptions = {}): void {
  const isNew = initial === undefined;
  let saved = initial;
  let version = initialVersion;
  let state: SaveState = 'clean';
  let savedAt: Date | undefined;
  let blocked: 'conflict' | 'gone' | undefined;
  let errors: FieldError[] = [];
  const errorValues = new Map<string, string>();
  const top = new Map<string, HTMLElement>();
  const draftSlug = saved?.slug ?? NEW_PRODUCT_SLUG;
  const baseForm = (): ProductForm => (saved ? formFromProduct(saved) : emptyForm());

  // Image slots: the state is here, the DOM follows it (renderSlots). Files and running uploads by slot key.
  let images: FormImage[] = [];
  const files = new Map<string, { file: File; type: UploadType }>();
  const uploads = new Map<string, AbortController>();
  const previous = new Map<string, FormImage | undefined>();
  const previews = new Map<string, string>();
  const progress = new Map<string, { bar: HTMLProgressElement; text: HTMLElement }>();
  const slotMessages = new Map<string, string>();
  let imagesAlert = '';

  // Artikelgruppen: checked groups (the state) and the checkboxes of the stored groups (loaded after the form).
  let groupChoice: string[] = [];
  let groupOptions: readonly AdminGroup[] | undefined;
  let groupsFailed = false;
  const groupsBox = el('fieldset', { id: 'f-groups', class: 'group-choice', tabindex: '-1', 'aria-describedby': 'f-groups-err f-groups-hint' });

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
  // Story 2.6: shipping of the product next to the price, same form of input (CHF prefix, decimal keyboard).
  const shippingInput = el('input', {
    id: 'f-shipping',
    name: 'shipping',
    inputmode: 'decimal',
    autocomplete: 'off',
    'aria-describedby': 'f-shipping-err f-shipping-hint',
  }) as HTMLInputElement;
  fields.set('f-shipping', shippingInput);
  const shippingBox = el('div', { class: 'prefix' }, el('span', {}, productText.currency), shippingInput);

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

  // Address: an input only before the first save, proposed from the German name until edited (Flow 6).
  let slugTouched = false;
  const slugInput = isNew
    ? (el('input', { id: 'f-slug', name: 'slug', autocomplete: 'off', spellcheck: 'false', maxlength: String(SLUG_MAX), 'aria-describedby': 'f-slug-err f-slug-hint' }) as HTMLInputElement)
    : undefined;
  if (slugInput) fields.set('f-slug', slugInput);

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

  const slotsBox = el('div', { class: 'slots' });
  const imagesAlertBox = el('p', { class: 'field-error', role: 'alert' });
  const hintsSlot = el('div', { class: 'hints' });
  const live = el('p', { class: 'visually-hidden', role: 'status' });
  const fileInput = el('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', class: 'visually-hidden', tabindex: '-1', 'aria-hidden': 'true' }) as HTMLInputElement;
  let fileTarget: string | undefined;

  // --- Read and write the form ----------------------------------------------------------------------------
  const checkedStatus = (): ProductStatus => (isNew ? 'hidden' : (productStatuses.find((s) => radios.get(s)!.checked) ?? saved!.status));
  const value = (key: string) => texts.get(key)!.value;
  const readForm = (): ProductForm => ({
    status: checkedStatus(),
    price: priceInput.value,
    shipping: shippingInput.value,
    slug: slugInput ? slugInput.value : saved!.slug,
    name: { de: value('name.de'), en: value('name.en') },
    short: { de: value('short.de'), en: value('short.en') },
    description: { de: value('description.de'), en: value('description.en') },
    images: [...images],
    groups: [...groupChoice].sort(),
  });
  const setForm = (form: ProductForm) => {
    priceInput.value = form.price;
    shippingInput.value = form.shipping;
    for (const s of productStatuses) radios.get(s)!.checked = s === form.status;
    if (slugInput) slugInput.value = form.slug;
    for (const field of ['name', 'short', 'description'] as const) {
      for (const lang of ['de', 'en'] as const) texts.get(`${field}.${lang}`)!.value = form[field][lang];
    }
    images = [...form.images];
    groupChoice = [...form.groups];
    renderSlots();
    renderGroups();
  };
  const dirty = () => !sameForm(readForm(), baseForm());

  // --- Head, notices, error summary -----------------------------------------------------------------------
  const h1 = el('h1', { id: 'h-ed', tabindex: '-1' });
  const headExtra = el('span', { class: 'head-extra' });
  const renderHead = () => {
    h1.textContent = saved ? saved.name.de : productText.newTitle;
    fill(
      headExtra,
      saved ? productPill(saved.status) : null,
      saved && saved.status !== 'hidden' ? el('a', { class: 'small', href: shopPath(saved.slug), target: '_blank', rel: 'noopener' }, productText.viewInShop) : null,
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
  const reason = el('span', { class: 'small save-why', id: 'save-why' });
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
    const isLive = saved && saved.status !== 'hidden' ? saved : undefined;
    fill(
      stateLine,
      el('span', { class: 'dot', 'aria-hidden': 'true' }),
      !saved && shown === 'clean' ? productText.newState : saveStateText(shown, saved?.status ?? 'hidden', savedAt),
      shown === 'saved' && isLive ? ' · ' : null,
      shown === 'saved' && isLive ? el('a', { href: shopPath(isLive.slug), target: '_blank', rel: 'noopener' }, productText.view) : null,
    );
    const waiting = imageSaveBlock(form);
    const disabled = state === 'saving' || !!blocked || !changed || waiting !== '';
    primary.textContent = state === 'saving' ? productText.saving : saveButtonLabel(form.status);
    if (disabled) primary.setAttribute('aria-disabled', 'true');
    else primary.removeAttribute('aria-disabled');
    // The reason is visible when an image holds saving back (Flow 7), otherwise only for screen readers.
    reason.textContent = waiting !== '' && state !== 'saving' ? waiting : !changed && !blocked && state !== 'saving' ? productText.noChangesReason : '';
    reason.classList.toggle('visually-hidden', waiting === '');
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
    statusChange.textContent = saved ? statusChangeHint(saved.status, form.status) : '';
    const price = parsePrice(form.price);
    priceChange.textContent = saved && price.ok && price.value !== null && price.value !== saved.price && saved.price !== null ? productText.priceChanged : '';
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
      images: images.filter((i) => i.kind === 'stored' || i.kind === 'new').map((i) => ({ alt: i.alt, rendering: i.rendering })),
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

  // --- Groups (Artikelgruppen) ---------------------------------------------------------------------------
  function renderGroups(): void {
    fields.set('f-groups', groupsBox);
    const legend = el('legend', { class: 'visually-hidden' }, productText.sectionGroups);
    if (groupsFailed) {
      fill(groupsBox, legend, el('p', { class: 'small muted' }, productText.groupsLoadError), errSpan('f-groups'));
      return;
    }
    if (!groupOptions) {
      fill(groupsBox, legend, el('p', { class: 'small muted' }, productText.groupsLoading), errSpan('f-groups'));
      return;
    }
    if (groupOptions.length === 0) {
      fill(groupsBox, legend, el('p', { class: 'small muted' }, productText.groupsEmpty), errSpan('f-groups'));
      return;
    }
    fill(
      groupsBox,
      legend,
      ...groupOptions.map((group) => {
        const id = `f-group-${group.slug}`;
        const box = el('input', { type: 'checkbox', id, name: 'groups', value: group.slug }) as HTMLInputElement;
        box.checked = groupChoice.includes(group.slug);
        box.addEventListener('change', () => {
          groupChoice = box.checked ? [...new Set([...groupChoice, group.slug])] : groupChoice.filter((g) => g !== group.slug);
          errors = errors.filter((e) => e.path !== 'groups');
          markErrors();
          renderSummary(false);
          update();
        });
        return el('label', { class: 'check', for: id }, box, el('span', {}, groupOptionLabel(group, productText.groupHidden)));
      }),
      errSpan('f-groups'),
    );
    markErrors();
  }

  async function loadGroups(): Promise<void> {
    try {
      const result = await listGroups(ctx.token);
      if (result.ok) groupOptions = result.data.groups;
      else groupsFailed = true;
    } catch (error) {
      if (!(error instanceof Unauthorized)) throw error;
      groupsFailed = true;
    }
    renderGroups();
  }

  // --- Image slots (EXPERIENCE `image-slot`, Flow 7) ------------------------------------------------------
  const slotIndex = (key: string) => images.findIndex((i) => i.key === key);
  const previewUrl = (image: FormImage): string | undefined =>
    previews.get(image.key) ?? (image.id && image.ext && saved ? smallImageUrl(saved.slug, { id: image.id, ext: image.ext }) : undefined);

  function chooseFile(target: string | undefined, multiple: boolean): void {
    fileTarget = target;
    fileInput.multiple = multiple;
    fileInput.value = '';
    fileInput.click();
  }

  function slotButton(label: string, onclick: () => void, attrs: Record<string, string | boolean | undefined> = {}): HTMLButtonElement {
    return el('button', { type: 'button', class: 'btn btn-secondary btn-small', ...attrs, onclick }, label) as HTMLButtonElement;
  }

  function dropTarget(node: HTMLElement, target: string | undefined): void {
    node.addEventListener('dragover', (event) => {
      event.preventDefault();
      node.classList.add('drag');
    });
    node.addEventListener('dragleave', () => node.classList.remove('drag'));
    node.addEventListener('drop', (event) => {
      event.preventDefault();
      node.classList.remove('drag');
      const dropped = (event as DragEvent).dataTransfer?.files;
      if (dropped && dropped.length > 0) void addFiles([...dropped], target);
    });
  }

  function altField(i: number, image: FormImage, lang: 'de' | 'en'): HTMLElement {
    const id = fieldId(`images[${i}].alt.${lang}`);
    const input = el('input', {
      id,
      name: `alt-${lang}-${i}`,
      autocomplete: 'off',
      lang: lang === 'en' ? 'en' : undefined,
      'aria-describedby': `${id}-err f-img-${i}-alt-hint${image.altCheck ? ` f-img-${i}-alt-check` : ''}`,
    }) as HTMLInputElement;
    input.value = image.alt[lang];
    input.addEventListener('input', () => {
      const at = slotIndex(image.key);
      if (at === -1) return;
      images[at] = { ...images[at], alt: { ...images[at].alt, [lang]: input.value } };
      update();
    });
    input.addEventListener('blur', () => recheck(id));
    fields.set(id, input);
    return el('div', { class: 'field' }, el('label', { for: id }, lang === 'de' ? productText.altDe : productText.altEn), input, errSpan(id));
  }

  function filledSlot(i: number, image: FormImage): Child[] {
    const src = previewUrl(image);
    const renderingId = fieldId(`images[${i}].rendering`);
    const box =
      image.kind === 'stored'
        ? (el('input', { type: 'checkbox', id: renderingId, 'aria-describedby': `${renderingId}-err` }) as HTMLInputElement)
        : undefined;
    if (box) {
      box.checked = image.rendering;
      box.addEventListener('change', () => {
        const at = slotIndex(image.key);
        if (at === -1) return;
        images[at] = { ...images[at], rendering: box.checked };
        renderSlots();
        (slotsBox.querySelector(`#${renderingId}`) as HTMLElement | null)?.focus();
        update();
      });
      box.addEventListener('blur', () => recheck(renderingId));
      fields.set(renderingId, box);
    }
    const last = images.length - 1;
    return [
      el(
        'div',
        { class: 'preview' },
        src ? el('img', { src, alt: '', width: String(image.width ?? ''), height: String(image.height ?? ''), decoding: 'async' }) : null,
        image.rendering ? el('span', { class: 'status-pill product-hidden tag' }, productText.renderingTag) : null,
      ),
      el(
        'div',
        { class: 'slot-actions' },
        slotButton(productText.replaceImage, () => chooseFile(image.key, false), { id: `f-img-${i}-replace` }),
        slotButton(productText.removeImage, () => removeSlot(image.key), { id: `f-img-${i}-remove` }),
        i > 0 ? slotButton(productText.moveFront, () => moveSlot(image.key, -1), { id: `f-img-${i}-front` }) : null,
        i < last ? slotButton(productText.moveBack, () => moveSlot(image.key, 1), { id: `f-img-${i}-back` }) : null,
      ),
      image.sourceWidth !== undefined && image.sourceWidth < 1200 ? el('p', { class: 'small muted' }, imageText.small(image.sourceWidth)) : null,
      image.altCheck ? el('p', { class: 'small alt-check', id: `f-img-${i}-alt-check` }, productText.altCheck) : null,
      altField(i, image, 'de'),
      altField(i, image, 'en'),
      el('span', { class: 'hint', id: `f-img-${i}-alt-hint` }, productText.altHint),
      box ? el('label', { class: 'check', for: renderingId }, box, el('span', {}, productText.rendering)) : null,
      box ? errSpan(renderingId) : null,
    ];
  }

  function uploadingSlot(image: FormImage): Child[] {
    const bar = el('progress', { max: '100', value: String(image.percent ?? 0), 'aria-label': image.file ?? '' }) as HTMLProgressElement;
    const text = el('p', { class: 'small' }, imageText.uploading(image.percent ?? 0));
    progress.set(image.key, { bar, text });
    return [
      el('p', { class: 'file-name small' }, image.file ?? ''),
      bar,
      text,
      el('div', { class: 'slot-actions' }, slotButton(productText.cancelUpload, () => uploads.get(image.key)?.abort())),
    ];
  }

  function failedSlot(i: number, image: FormImage): Child[] {
    const refused = slotMessages.get(image.key);
    return [
      el('p', { role: 'alert' }, el('strong', {}, productText.uploadFailedTitle), el('br'), el('span', { class: 'small' }, refused ?? imageText.failed(image.file ?? ''))),
      el(
        'div',
        { class: 'slot-actions' },
        files.has(image.key) && !refused ? slotButton(productText.retryUpload, () => void retry(image.key), { id: `f-img-${i}-retry` }) : null,
        slotButton(productText.otherImage, () => chooseFile(image.key, false)),
        slotButton(productText.removeImage, () => removeSlot(image.key)),
      ),
    ];
  }

  function emptySlot(i: number, lost?: FormImage): Child[] {
    const message = slotMessages.get(lost?.key ?? `empty-${i}`);
    return [
      el(
        'div',
        { class: 'drop' },
        lost ? el('p', { class: 'small lost' }, productText.uploadAgain) : null,
        el('p', { class: 'small muted' }, productText.dropHere),
        slotButton(productText.chooseImage, () => chooseFile(lost?.key, !lost), { id: `f-img-${i}-choose` }),
      ),
      message ? el('p', { class: 'field-error', role: 'alert' }, message) : null,
      lost ? el('div', { class: 'slot-actions' }, slotButton(productText.removeImage, () => removeSlot(lost.key))) : null,
    ];
  }

  function renderSlots(): void {
    for (const key of [...fields.keys()]) if (key.startsWith('f-img-')) fields.delete(key);
    for (const key of [...errSpans.keys()]) if (key.startsWith('f-img-')) errSpans.delete(key);
    progress.clear();
    const nodes: HTMLElement[] = [];
    for (let i = 0; i < MAX_IMAGES; i += 1) {
      const image = images[i];
      const id = `f-img-${i}`;
      const kind = image?.kind ?? 'empty';
      const body: Child[] =
        kind === 'stored' || kind === 'new'
          ? filledSlot(i, image!)
          : kind === 'uploading'
            ? uploadingSlot(image!)
            : kind === 'failed'
              ? failedSlot(i, image!)
              : emptySlot(i, image);
      const slot = el(
        'div',
        { class: `slot image-slot ${kind}`, id, tabindex: '-1', role: 'group', 'aria-labelledby': `${id}-title` },
        el('div', { class: 'slot-title' }, el('span', { class: 'label', id: `${id}-title` }, slotTitle(i))),
        ...body,
        errSpan(id),
      );
      // Dropping on a filled slot replaces its image; on an empty one it fills the free slots from the left.
      if (!isNew && kind !== 'uploading') dropTarget(slot, image?.key);
      fields.set(id, slot);
      nodes.push(slot);
    }
    fill(slotsBox, ...nodes);
    imagesAlertBox.textContent = imagesAlert;
    markErrors();
  }

  function setUploadProgress(key: string, percent: number): void {
    const at = slotIndex(key);
    if (at === -1) return;
    images[at] = { ...images[at], percent };
    const shown = progress.get(key);
    if (shown) {
      shown.bar.value = Math.round(percent);
      shown.text.textContent = imageText.uploading(percent);
    }
  }

  /** Files chosen or dropped: checked in the browser, then uploaded one by one (Flow 7). */
  async function addFiles(list: File[], target: string | undefined): Promise<void> {
    imagesAlert = '';
    for (const key of [...slotMessages.keys()]) if (!images.some((i) => i.key === key && i.kind === 'failed')) slotMessages.delete(key);
    if (list.length === 0) return;
    let chosen = list;
    if (target !== undefined) {
      chosen = list.slice(0, 1);
      if (list.length > 1) imagesAlert = imageText.tooMany(list.length - 1);
    } else {
      const free = MAX_IMAGES - images.length;
      chosen = list.slice(0, Math.max(free, 0));
      if (list.length > chosen.length) imagesAlert = imageText.tooMany(list.length - chosen.length);
    }
    for (const file of chosen) {
      const bytes = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
      const check = checkImageFile(file, bytes);
      const at = target !== undefined ? slotIndex(target) : -1;
      if (!check.ok) {
        // The slot stays as it was; the message stands at it (EXPERIENCE «Datei abgelehnt»).
        slotMessages.set(at !== -1 && images[at].kind === 'lost' ? images[at].key : at !== -1 ? images[at].key : `empty-${images.length}`, check.message);
        if (at !== -1 && images[at].kind !== 'lost') imagesAlert = check.message;
        continue;
      }
      const key = newSlotKey();
      files.set(key, { file, type: check.type });
      const before = at !== -1 ? images[at] : undefined;
      const slot: FormImage = {
        kind: 'uploading',
        key,
        alt: before ? { ...before.alt } : { de: '', en: '' },
        rendering: false,
        file: file.name,
        percent: 0,
        ...(before?.kind === 'stored' ? { replaces: before.id } : before?.replaces ? { replaces: before.replaces } : {}),
        ...(before && (before.kind === 'stored' || before.kind === 'new') && (before.alt.de.trim() || before.alt.en.trim()) ? { altCheck: true } : {}),
      };
      if (before) {
        uploads.get(before.key)?.abort();
        previous.set(key, before.kind === 'uploading' ? previous.get(before.key) : before);
        images[at] = slot;
      } else {
        if (images.length >= MAX_IMAGES) break;
        images.push(slot);
      }
      void runUpload(key);
    }
    renderSlots();
    update();
  }

  async function retry(key: string): Promise<void> {
    const at = slotIndex(key);
    if (at === -1) return;
    slotMessages.delete(key);
    images[at] = { ...images[at], kind: 'uploading', percent: 0 };
    renderSlots();
    update();
    await runUpload(key);
  }

  function settleUpload(key: string, next: FormImage | undefined | 'failed', message?: string): void {
    uploads.delete(key);
    const at = slotIndex(key);
    if (at === -1) return;
    if (next === 'failed') {
      images[at] = { ...images[at], kind: 'failed' };
      if (message) slotMessages.set(key, message);
    } else if (next === undefined) {
      images.splice(at, 1);
    } else {
      images[at] = next;
    }
    renderSlots();
    update();
  }

  async function runUpload(key: string): Promise<void> {
    const source = files.get(key);
    if (!source || !saved) return;
    const controller = new AbortController();
    uploads.set(key, controller);
    const aborted = () => {
      // «Hochladen abbrechen»: the slot goes back to what it was (empty or the replaced image).
      settleUpload(key, previous.get(key));
      previous.delete(key);
    };
    let resized: ResizedImage;
    try {
      resized = await resizeImage(source.file, source.type);
    } catch {
      settleUpload(key, 'failed', imageText.format);
      return;
    }
    if (controller.signal.aborted) return aborted();
    const at = slotIndex(key);
    if (at === -1) return;
    let grant: Awaited<ReturnType<typeof requestImageUpload>>;
    try {
      grant = await requestImageUpload(ctx.token, saved.slug, {
        contentType: resized.type,
        bytes: source.file.size,
        ...(() => {
          const replaces = replacesFor(readForm(), saved, images[at]);
          return replaces ? { replaces } : {};
        })(),
      });
    } catch (error) {
      if (error instanceof Unauthorized) {
        settleUpload(key, 'failed');
        sessionExpired();
        return;
      }
      throw error;
    }
    if (controller.signal.aborted) return aborted();
    if (!grant.ok) {
      settleUpload(key, 'failed', grant.status === 400 || grant.status === 404 ? imageText.refused(grant.code) : undefined);
      return;
    }
    const total = resized.variants.l.size + resized.variants.s.size;
    let done = 0;
    for (const target of grant.data.uploads) {
      const blob = resized.variants[target.variant];
      if (blob.size > grant.data.maxBytes) {
        settleUpload(key, 'failed', imageText.size(blob.size));
        return;
      }
      const outcome = await uploadVariant(target.url, target.fields, blob, (loaded) => setUploadProgress(key, ((done + loaded) / total) * 100), controller.signal);
      if (outcome === 'aborted') return aborted();
      if (outcome === 'failed') {
        settleUpload(key, 'failed');
        return;
      }
      done += blob.size;
    }
    const now = slotIndex(key);
    if (now === -1) return;
    const old = previews.get(key);
    if (old) URL.revokeObjectURL(old);
    previews.set(key, URL.createObjectURL(resized.variants.s));
    previous.delete(key);
    const slot = images[now];
    settleUpload(key, {
      ...slot,
      kind: 'new',
      id: grant.data.imageId,
      ext: grant.data.ext,
      width: resized.width,
      height: resized.height,
      sourceWidth: resized.sourceWidth,
      percent: 100,
    });
    const index = slotIndex(key);
    live.textContent = imageText.uploaded(index + 1);
    // Flow 7 step 3: focus on «Bildbeschreibung Deutsch» (unless the operator is typing elsewhere).
    if (document.activeElement === document.body || slotsBox.contains(document.activeElement)) {
      (slotsBox.querySelector(`#${fieldId(`images[${index}].alt.de`)}`) as HTMLElement | null)?.focus();
    }
  }

  function removeSlot(key: string): void {
    const at = slotIndex(key);
    if (at === -1) return;
    uploads.get(key)?.abort();
    uploads.delete(key);
    images.splice(at, 1);
    slotMessages.delete(key);
    errors = errors.filter((e) => !e.path.startsWith('images'));
    renderSlots();
    renderSummary(false);
    update();
    live.textContent = imageText.removed(at + 1);
    const next = slotsBox.querySelector(`#f-img-${Math.min(at, images.length)}`) as HTMLElement | null;
    next?.focus();
  }

  function moveSlot(key: string, delta: -1 | 1): void {
    const at = slotIndex(key);
    const to = at + delta;
    if (at === -1 || to < 0 || to >= images.length) return;
    images = moveItem(images, at, delta);
    errors = errors.filter((e) => !e.path.startsWith('images'));
    renderSlots();
    renderSummary(false);
    update();
    live.textContent = imageText.moved(to);
    // Focus stays on the moved image: its opposite button, or the same one when it has no opposite (edge).
    const opposite = slotsBox.querySelector(`#f-img-${to}-${delta === -1 ? 'back' : 'front'}`) as HTMLElement | null;
    const same = slotsBox.querySelector(`#f-img-${to}-${delta === -1 ? 'front' : 'back'}`) as HTMLElement | null;
    (opposite ?? same ?? (slotsBox.querySelector(`#f-img-${to}`) as HTMLElement | null))?.focus();
  }

  fileInput.addEventListener('change', () => {
    const chosen = fileInput.files ? [...fileInput.files] : [];
    const target = fileTarget;
    fileTarget = undefined;
    void addFiles(chosen, target);
  });

  // --- Errors ---------------------------------------------------------------------------------------------
  const fieldValue = (path: string): string => {
    const node = fields.get(fieldId(path));
    if (!node) return '';
    return node instanceof HTMLInputElement && node.type === 'checkbox' ? String(node.checked) : ((node as HTMLInputElement).value ?? '');
  };

  function markErrors(): void {
    for (const node of fields.values()) node.removeAttribute('aria-invalid');
    for (const span of errSpans.values()) span.textContent = '';
    for (const node of fields.values()) if (node.classList.contains('slot')) node.classList.remove('invalid');
    priceBox.classList.remove('invalid');
    shippingBox.classList.remove('invalid');
    for (const label of radioLabels.values()) label.classList.remove('invalid');
    for (const e of errors) {
      const id = fieldId(e.path === 'images' ? 'images[0]' : e.path);
      const node = fields.get(id) ?? (e.path === 'images' ? fields.get('f-img-0') : undefined);
      if (node && !node.classList.contains('slot')) node.setAttribute('aria-invalid', 'true');
      if (node?.classList.contains('slot')) node.classList.add('invalid');
      const span = errSpans.get(id);
      if (span) span.textContent = span.textContent ? `${span.textContent} ${e.message}` : e.message;
      if (e.path === 'price' || e.path === 'shipping') {
        (e.path === 'price' ? priceBox : shippingBox).classList.add('invalid');
        if (e.kind === 'product_not_listable') {
          // Price blocks «Verfügbar»; missing shipping blocks the status that is checked (also «Ausverkauft»).
          const checked = [...radios].find(([, input]) => input.checked)?.[0];
          const status: ProductStatus = e.path === 'shipping' && checked ? checked : 'visible';
          radios.get(status)!.setAttribute('aria-invalid', 'true');
          radioLabels.get(status)!.classList.add('invalid');
        }
      }
    }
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
          const id = e.path === 'images' ? 'f-img-0' : fieldId(e.path);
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
      // Errors only the API knows (www blockers, a taken address) stay until the value changes.
      const serverOnly = (e.kind === 'product_not_listable' && e.path !== 'price' && e.path !== 'shipping') || e.path === 'slug';
      return serverOnly && fieldValue(e.path) === errorValues.get(e.path);
    });
    errors = [...errors.filter((e) => fieldId(e.path) !== id), ...now, ...kept];
    markErrors();
    renderSummary(false);
  }

  // --- Actions --------------------------------------------------------------------------------------------
  function abortUploads(): void {
    for (const controller of uploads.values()) controller.abort();
    uploads.clear();
  }

  function discard(): void {
    abortUploads();
    slotMessages.clear();
    imagesAlert = '';
    setForm(baseForm());
    slugTouched = false;
    errors = [];
    markErrors();
    renderSummary(false);
    setTop('failed', null);
    setTop('restored', null);
    state = savedAt ? 'saved' : 'clean';
    update();
  }

  function sessionExpired(): void {
    sessionStorage.setItem(DRAFT_KEY, draftText(draftSlug, saved ? version : 0, readForm()));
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
        void showProductEditor(ctx, saved!.slug);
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

  /** «Diese Adresse hat schon «X».»: the name of the product that has the address (none: a deleted one). */
  async function slugTakenError(slug: string): Promise<FieldError> {
    let name: string | undefined;
    try {
      const other = await getProduct(ctx.token, slug);
      if (other.ok) name = other.data.product.name.de;
    } catch (error) {
      if (!(error instanceof Unauthorized)) throw error;
    }
    return { path: 'slug', kind: 'invalid_product', label: productText.address, message: slugText.taken(name) };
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
      result = saved ? await updateProduct(ctx.token, saved.slug, version, check.body) : await createProduct(ctx.token, check.body);
    } catch (error) {
      if (error instanceof Unauthorized) {
        sessionExpired();
        return;
      }
      throw error;
    }
    if (result.ok && !saved) {
      // Flow 6 step 3: the address of the new product replaces /neu, the editor opens it, focus on h1.
      const product = result.data.product;
      sessionStorage.removeItem(DRAFT_KEY);
      leaveProducts();
      ctx.replacePath(productPath(product.slug));
      editorPage(ctx, product, versionFromEtag(result.etag, product.version), EMPTY_LOG, { created: { publishOk: result.data.publish.ok } });
      return;
    }
    if (result.ok && saved) {
      saved = result.data.product;
      version = versionFromEtag(result.etag, saved.version);
      savedAt = new Date();
      sessionStorage.removeItem(DRAFT_KEY);
      // Changes made while saving count as new changes; otherwise show the stored values («39.50», trimmed).
      if (sameForm(readForm(), sent)) {
        const kept = new Map(images.map((i) => [i.id, i]));
        setForm(formFromProduct(saved));
        // Keep the local previews of images just uploaded (the CDN copy is the same file).
        images = images.map((i) => {
          const before = kept.get(i.id);
          const url = before ? previews.get(before.key) : undefined;
          if (url && before) {
            previews.delete(before.key);
            previews.set(i.key, url);
          }
          return i;
        });
        renderSlots();
      }
      state = 'saved';
      renderHead();
      if (!result.data.publish.ok) setTop('stale', staleNotice());
      update();
      void loadLog();
      return;
    }
    if (result.ok) return;
    const code = result.error?.code ?? result.code;
    if (result.status === 400 && code === 'slug_taken') {
      state = 'dirty';
      showErrors([{ path: 'slug', kind: 'invalid_product', label: productText.address, message: slugText.takenByGroup }]);
    } else if (result.status === 400 && code === 'product_exists') {
      state = 'dirty';
      showErrors([await slugTakenError(check.body.slug ?? '')]);
    } else if (result.status === 400 && code === 'catalog_full') {
      state = 'failed';
      setTop('failed', notice('error', productText.saveFailedTitle, productText.catalogFull));
    } else if (result.status === 400 && (code === 'invalid_product' || code === 'product_not_listable' || code === 'invalid_image') && result.error?.fields?.length) {
      state = 'dirty';
      showErrors(formFieldErrors(sent, result.error.fields, code as ProductErrorKind, check.body));
    } else if (result.status === 409) {
      blocked = 'conflict';
      setTop('conflict', conflictNotice());
    } else if (result.status === 404 && saved) {
      blocked = 'gone';
      setTop('gone', goneNotice());
    } else {
      state = 'failed';
      setTop('failed', notice('error', productText.saveFailedTitle, result.status === 400 ? productText.rejectedText : productText.saveFailedText));
    }
    update();
    if (errors.length === 0) (topSlot.querySelector('.notice') as HTMLElement | null)?.focus();
  }

  // --- Delete ---------------------------------------------------------------------------------------------
  const deleteArea = el('div', { class: 'delete-area' });
  function showDeleteButton(focus = false): void {
    const start = button(productText.deleteButton, 'danger', () => showDeleteConfirm());
    fill(deleteArea, el('p', { class: 'small muted' }, productText.deleteHint), start);
    if (focus) start.focus();
  }
  function showDeleteConfirm(): void {
    if (!saved) return;
    const product = saved;
    const c = deleteConfirm(product);
    const question = el('p', { id: 'del-t', tabindex: '-1' }, el('b', {}, c.title), el('br'), el('span', { class: 'small' }, c.text));
    const failure = el('p', { class: 'field-error', role: 'alert' });
    const no = button(productText.deleteNo, 'secondary', () => showDeleteButton(true));
    const yes = button(productText.deleteYes, 'danger', () => {
      yes.setAttribute('disabled', '');
      no.setAttribute('disabled', '');
      void guarded(ctx, async () => {
        const result = await deleteProduct(ctx.token, product.slug, version);
        if (result.ok) {
          const done = deletedNotice(product.name.de);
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
    if (!saved) return;
    try {
      renderLog(await productHistory(ctx.token, saved.slug));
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
      abortUploads();
      for (const url of previews.values()) URL.revokeObjectURL(url);
      previews.clear();
    },
  };

  // --- Assemble -------------------------------------------------------------------------------------------
  const addressField = slugInput
    ? el(
        'div',
        { class: 'field' },
        el('label', { for: 'f-slug' }, productText.address),
        el('div', { class: 'prefix' }, el('span', {}, productText.addressPrefix), slugInput),
        errSpan('f-slug'),
        el('span', { class: 'hint', id: 'f-slug-hint' }, productText.addressNewHint),
      )
    : el(
        'div',
        { class: 'field' },
        el('span', { class: 'label' }, productText.address),
        el('span', { class: 'slug' }, 'digitaluniverse.ch/de/shop/', el('b', {}, saved!.slug), '/'),
        el('span', { class: 'hint' }, productText.addressHint),
      );
  const statusCard = el(
    'div',
    { class: 'card stack', 'aria-labelledby': 'h-st' },
    el('h2', { id: 'h-st' }, productText.sectionStatus),
    el(
      'div',
      { class: 'amounts' },
      el(
        'div',
        { class: 'field' },
        el('label', { for: 'f-price' }, productText.price),
        priceBox,
        errSpan('f-price'),
        el('span', { class: 'hint', id: 'f-price-hint' }, productText.priceHint),
        priceChange,
      ),
      el(
        'div',
        { class: 'field' },
        el('label', { for: 'f-shipping' }, productText.shipping),
        shippingBox,
        errSpan('f-shipping'),
        el('span', { class: 'hint', id: 'f-shipping-hint' }, productText.shippingHint),
      ),
    ),
    isNew
      ? el('div', { class: 'field' }, el('span', { class: 'label' }, productText.statusLegend), productPill('hidden'), el('p', { class: 'small muted' }, productText.newStatusHint))
      : el('fieldset', { 'aria-describedby': 'f-status-hint' }, el('legend', {}, productText.statusLegend), ...productStatuses.map((s) => radioLabels.get(s)!)),
    isNew ? null : el('p', { class: 'small muted', id: 'f-status-hint' }, productText.statusHint),
    isNew ? null : statusChange,
    el('hr', { class: 'sep' }),
    addressField,
  );
  const deleteCard = isNew
    ? null
    : el('div', { class: 'card stack', 'aria-labelledby': 'h-del' }, el('h2', { id: 'h-del', class: 'h-small' }, productText.sectionDelete), deleteArea);
  const imagesCard = el(
    'div',
    { class: 'card stack', id: 'f-images', tabindex: '-1', 'aria-labelledby': 'h-img' },
    el('div', {}, el('h2', { id: 'h-img' }, productText.sectionImages), el('p', { class: 'small muted' }, productText.imagesLead)),
    isNew ? el('p', { class: 'small' }, productText.imagesAfterCreate) : slotsBox,
    imagesAlertBox,
    hintsSlot,
    live,
    fileInput,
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
  const groupsCard = el(
    'div',
    { class: 'card stack', 'aria-labelledby': 'h-grp' },
    el('h2', { id: 'h-grp' }, productText.sectionGroups),
    el('p', { class: 'small muted', id: 'f-groups-hint' }, productText.groupsLead),
    groupsBox,
  );
  const logCard = isNew ? null : el('div', { class: 'card stack', 'aria-labelledby': 'h-log' }, el('h2', { id: 'h-log' }, productText.sectionLog), logList);

  // Saved values, or the changes kept over a new login (EXPERIENCE «Sitzung abgelaufen»).
  const rawDraft = sessionStorage.getItem(DRAFT_KEY);
  const draft = parseProductDraft(rawDraft, draftSlug, saved ? version : 0, saved?.images ?? [], baseForm().shipping, saved ? groupsOf(saved) : []);
  if (rawDraft && rawDraft.includes(`"slug":${JSON.stringify(draftSlug)}`)) sessionStorage.removeItem(DRAFT_KEY);
  setForm(draft ?? baseForm());
  if (draft) {
    setTop('restored', notice('neutral', productText.restored));
    slugTouched = isNew && draft.slug !== slugFromName(draft.name.de);
  }

  for (const node of [priceInput, shippingInput, ...texts.values(), ...radios.values(), ...(slugInput ? [slugInput] : [])]) {
    node.addEventListener('input', () => update());
    node.addEventListener('change', () => update());
  }
  if (slugInput) {
    slugInput.addEventListener('input', () => {
      slugTouched = slugInput.value.trim() !== '';
      update();
    });
    texts.get('name.de')!.addEventListener('input', () => {
      if (slugTouched) return;
      slugInput.value = slugFromName(value('name.de'));
      update();
    });
  }
  for (const [id, node] of fields) if (!id.startsWith('f-img-')) node.addEventListener('blur', () => recheck(id));
  priceInput.addEventListener('blur', () => {
    const price = parsePrice(priceInput.value);
    if (price.ok && price.value !== null && priceInput.value !== priceInputText(price.value)) {
      priceInput.value = priceInputText(price.value);
      update();
    }
  });
  shippingInput.addEventListener('blur', () => {
    const shipping = parseShipping(shippingInput.value);
    if (shipping.ok && shipping.value !== null && shippingInput.value !== priceInputText(shipping.value)) {
      shippingInput.value = priceInputText(shipping.value);
      update();
    }
  });

  renderHead();
  void loadGroups();
  if (!isNew) showDeleteButton();
  renderLog(history);
  if (options.created) {
    savedAt = new Date();
    state = 'saved';
    if (!options.created.publishOk) setTop('stale', staleNotice());
    void loadLog();
  }
  update();

  ctx.show(
    el(
      'section',
      { class: 'editor', 'aria-labelledby': 'h-ed' },
      el('p', { class: 'back' }, link(PRODUCTS_PATH, ctx.navigate, { class: 'small' }, productText.back)),
      el('div', { class: 'head-row editor-head' }, h1, headExtra),
      topSlot,
      summarySlot,
      el('div', { class: 'detail product-detail' }, el('div', { class: 'editor-main' }, imagesCard, textsCard, logCard), el('aside', { class: 'editor-aside' }, statusCard, groupsCard, deleteCard)),
      saveBar,
    ),
  );
  // Flow 6: a new product starts in «Name Deutsch»; after creating, focus goes to the heading.
  if (isNew) texts.get('name.de')!.focus();
  else if (options.created) h1.focus();
}
