// Page «Gruppen» of the admin (Artikelgruppen): list with the number of products per group and the section
// «Gelöscht»; editor with texts DE/EN, SEO title and meta description DE/EN (optional), order (number), status
// «Sichtbar» / «Verborgen», one image (same pipeline as product images: resized in the browser to 1400/640,
// presigned POST straight to S3, alt texts DE/EN), change log, delete with inline confirmation (only an empty
// group; the API names the products still in it). /admin/gruppen/neu creates a group, the image comes after the
// first save. Every node comes from el(); group texts only ever as text nodes or input values (AD-21).
import { GROUP_LIMITS, type GroupStatus, type StoredGroup } from '../../../../shared/src/groups.ts';
import { SLUG_MAX, type UploadType } from '../../../../shared/src/products.ts';
import { checkImageFile, GROUPS_PATH, groupPath, imageText, leaveText, NEW_GROUP_PATH, shopPath, slugFromName, smallImageUrl, swissTime, type FieldError } from '../../admin';
import {
  checkGroupForm,
  deletedGroupLine,
  emptyGroupForm,
  groupDeleteConfirm,
  groupErrorText,
  groupFieldErrors,
  groupFieldId,
  groupFormFromGroup,
  groupListSummary,
  groupLogLine,
  groupRow,
  groupStatuses,
  groupStatusLabel,
  groupStatusText,
  groupText,
  notEmptyProducts,
  notEmptyText,
  sameGroupForm,
  type GroupForm,
  type GroupFormImage,
  type GroupList,
  type GroupLogEntry,
} from '../../admin-groups';
import { Unauthorized, type ApiResult } from './api';
import { createGroup, deleteGroup, getGroup, groupHistory, listGroups, requestGroupImageUpload, updateGroup } from './groups-api';
import { resizeImage } from './image-resize';
import { uploadVariant, versionFromEtag } from './products-api';
import type { ProductsContext } from './products-views';
import { el, fill, link, messageView, notice, type Child } from './views';

export type GroupsContext = ProductsContext;

interface Flash {
  readonly kind: 'error' | 'neutral';
  readonly title: string;
  readonly text?: string;
}

/** Notice for the next list view (after delete). */
let flash: Flash | undefined;

interface EditorHandle {
  dirty(): boolean;
  confirmLeave(path: string, proceed: () => void): void;
  dispose(): void;
}

let editor: EditorHandle | undefined;

/** Navigation while the group editor has unsaved changes: inline confirmation, returns true. */
export function guardGroupNavigation(path: string, proceed: () => void): boolean {
  if (!editor || !editor.dirty()) return false;
  editor.confirmLeave(path, proceed);
  return true;
}

/** Leaves the group editor (removes the beforeunload warning, stops an upload). */
export function leaveGroups(): void {
  const current = editor;
  editor = undefined;
  current?.dispose();
}

async function guarded(ctx: GroupsContext, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error) {
    if (error instanceof Unauthorized) {
      leaveGroups();
      ctx.login();
      return;
    }
    throw error;
  }
}

function button(label: string, kind: 'primary' | 'secondary' | 'danger', onclick: () => void, attrs: Record<string, string | boolean | undefined> = {}): HTMLButtonElement {
  return el('button', { type: 'button', class: `btn btn-${kind}`, ...attrs, onclick }, label) as HTMLButtonElement;
}

export function groupPill(status: GroupStatus): HTMLElement {
  return el('span', { class: `status-pill product-${status === 'visible' ? 'visible' : 'hidden'}` }, el('span', { class: 'dot', 'aria-hidden': 'true' }), groupStatusLabel[status]);
}

function skeletons(): HTMLElement {
  return el('div', { 'aria-busy': 'true' }, el('div', { class: 'skeleton' }), el('div', { class: 'skeleton' }));
}

// ---------------------------------------------------------------------------------------------------------
// List /admin/gruppen

export async function showGroupList(ctx: GroupsContext): Promise<void> {
  const head = () => el('div', { class: 'head-row' }, el('h1', { id: 'h-groups', tabindex: '-1' }, groupText.title));
  ctx.show(el('section', { class: 'products groups' }, head(), el('p', { class: 'muted lead' }, groupText.lead), skeletons()));
  await guarded(ctx, async () => {
    const result = await listGroups(ctx.token);
    if (!result.ok) {
      ctx.show(
        el(
          'section',
          { class: 'products groups' },
          head(),
          notice('error', groupText.loadErrorList, groupText.loadErrorText, el('br'), button(groupText.reload, 'secondary', () => void showGroupList(ctx))),
        ),
      );
      return;
    }
    ctx.show(groupListPage(ctx, result.data));
    if (flash) (document.querySelector('.groups .notice') as HTMLElement | null)?.focus();
    flash = undefined;
  });
}

export function groupListPage(ctx: Pick<GroupsContext, 'navigate' | 'me'>, data: GroupList): HTMLElement {
  const groups = data.groups;
  const create = link(NEW_GROUP_PATH, ctx.navigate, { class: 'btn btn-primary' }, groupText.create);
  const table =
    groups.length === 0
      ? el('div', { class: 'empty' }, el('p', { class: 'empty-title' }, groupText.empty), el('p', { class: 'muted' }, groupText.emptyText))
      : el(
          'table',
          { class: 'items' },
          el('thead', {}, el('tr', {}, ...groupText.columns.map((c, i) => el('th', { class: i === 0 || i === 3 ? 'r' : i === 5 ? 'hide-m' : undefined }, c)))),
          el(
            'tbody',
            {},
            ...groups.map((group) => {
              const r = groupRow(group);
              const thumb = r.thumb
                ? el('img', { class: 'thumb', src: r.thumb, alt: '', width: '56', height: '44', loading: 'lazy', decoding: 'async' })
                : el('span', { class: 'thumb none', 'aria-hidden': 'true' });
              return el(
                'tr',
                { class: r.hidden ? 'hidden-row' : undefined, 'data-group': r.slug },
                el('td', { class: 'r pos' }, r.order),
                el('td', { class: 'thumb-cell' }, thumb),
                el('td', { class: 'item' }, link(r.href, ctx.navigate, { class: 'name' }, r.nameDe), el('span', { class: 'en', lang: 'en' }, r.nameEn)),
                el('td', { class: 'r' }, r.products),
                el('td', { class: 'state' }, groupPill(r.status)),
                el('td', { class: 'hide-m muted changed' }, r.changed),
              );
            }),
          ),
        );
  return el(
    'section',
    { class: 'products groups', 'aria-labelledby': 'h-groups' },
    el('div', { class: 'head-row' }, el('h1', { id: 'h-groups', tabindex: '-1' }, groupText.title), el('div', { class: 'head-actions' }, create)),
    el('p', { class: 'muted lead' }, groupText.lead),
    flash ? Object.assign(notice(flash.kind, flash.title, flash.text), { tabIndex: -1 }) : null,
    data.publishedRevision < data.revision ? notice('error', groupText.staleTitle, groupText.staleText) : null,
    table,
    groups.length > 0 ? el('p', { class: 'small muted' }, groupListSummary(groups)) : null,
    data.deleted.length > 0
      ? el(
          'section',
          { class: 'deleted', 'aria-labelledby': 'h-deleted' },
          el('h2', { id: 'h-deleted' }, groupText.deletedTitle),
          el('p', { class: 'small muted' }, groupText.deletedLead),
          el('ul', { class: 'deleted-list' }, ...data.deleted.map((d) => el('li', { class: 'small' }, deletedGroupLine(d, ctx.me)))),
        )
      : null,
  );
}

// ---------------------------------------------------------------------------------------------------------
// Editor /admin/gruppen/<slug> and /admin/gruppen/neu

const EMPTY_LOG: ApiResult<{ entries: GroupLogEntry[] }> = { ok: true, status: 200, data: { entries: [] } };

export async function showGroupEditor(ctx: GroupsContext, slug: string): Promise<void> {
  const back = () => el('p', { class: 'back' }, link(GROUPS_PATH, ctx.navigate, { class: 'small' }, groupText.back));
  ctx.show(el('section', { class: 'editor' }, back(), el('h1', { class: 'visually-hidden' }, groupText.title), skeletons()));
  await guarded(ctx, async () => {
    const [result, history] = await Promise.all([getGroup(ctx.token, slug), groupHistory(ctx.token, slug)]);
    if (!result.ok && result.status === 404) {
      ctx.show(messageView(groupText.notFound, undefined, back()));
      return;
    }
    if (!result.ok) {
      ctx.show(
        el(
          'section',
          { class: 'editor' },
          back(),
          el('h1', {}, groupText.title),
          notice('error', groupText.loadErrorGroup, groupText.loadErrorText, el('br'), button(groupText.reload, 'secondary', () => void showGroupEditor(ctx, slug))),
        ),
      );
      return;
    }
    const group = result.data.group;
    groupEditorPage(ctx, group, versionFromEtag(result.etag, group.version), history);
  });
}

export function showNewGroup(ctx: GroupsContext): void {
  groupEditorPage(ctx, undefined, 0, EMPTY_LOG);
}

type TextKey = 'name' | 'short' | 'description' | 'seoTitle' | 'seoDescription';

function groupEditorPage(ctx: GroupsContext, initial: StoredGroup | undefined, initialVersion: number, history: ApiResult<{ entries: GroupLogEntry[] }>, created = false): void {
  const isNew = initial === undefined;
  let saved = initial;
  let version = initialVersion;
  let saving = false;
  let savedAt: Date | undefined = created ? new Date() : undefined;
  let failed = false;
  let blocked = false;
  let errors: FieldError[] = [];
  const top = new Map<string, HTMLElement>();
  const baseForm = (): GroupForm => (saved ? groupFormFromGroup(saved) : emptyGroupForm());

  // --- Fields ---------------------------------------------------------------------------------------------
  const fields = new Map<string, HTMLElement>();
  const errSpans = new Map<string, HTMLElement>();
  const errSpan = (id: string) => {
    const span = el('span', { class: 'field-error', id: `${id}-err` });
    errSpans.set(id, span);
    return span;
  };
  const texts = new Map<string, HTMLInputElement | HTMLTextAreaElement>();
  const labels: Record<TextKey, string> = {
    name: groupText.name,
    short: groupText.short,
    description: groupText.description,
    seoTitle: groupText.seoTitle,
    seoDescription: groupText.seoDescription,
  };
  const maxOf: Partial<Record<TextKey, number>> = { name: GROUP_LIMITS.name, short: GROUP_LIMITS.short, seoTitle: GROUP_LIMITS.seoTitle, seoDescription: GROUP_LIMITS.seoDescription };
  const counters = new Map<string, HTMLElement>();
  const textField = (key: TextKey, lang: 'de' | 'en'): HTMLElement => {
    const id = groupFieldId(`${key}.${lang}`);
    const hint = key === 'short' ? groupText.shortHint : key === 'description' ? groupText.descriptionHint : undefined;
    const counted = key === 'short' || key === 'seoTitle' || key === 'seoDescription';
    const describedBy = [`${id}-err`, hint ? `${id}-hint` : undefined, counted ? `${id}-count` : undefined].filter(Boolean).join(' ');
    const attrs = { id, name: `${key}-${lang}`, lang: lang === 'en' ? 'en' : undefined, 'aria-describedby': describedBy };
    const input =
      key === 'name' || key === 'seoTitle'
        ? (el('input', { ...attrs, autocomplete: 'off' }) as HTMLInputElement)
        : (el('textarea', { ...attrs, rows: key === 'description' ? '6' : '2' }) as HTMLTextAreaElement);
    texts.set(`${key}.${lang}`, input);
    fields.set(id, input);
    const counter = counted ? el('span', { class: 'count', id: `${id}-count` }) : null;
    if (counter) counters.set(`${key}.${lang}`, counter);
    return el(
      'div',
      { class: 'field' },
      el('label', { for: id }, `${labels[key]} ${lang === 'de' ? groupText.german : groupText.english}`),
      input,
      errSpan(id),
      hint ? el('span', { class: 'hint', id: `${id}-hint` }, hint) : null,
      counter,
    );
  };
  const pair = (key: TextKey) => [el('p', { class: 'pair-title' }, labels[key]), el('div', { class: 'pair' }, textField(key, 'de'), textField(key, 'en'))];

  const orderInput = el('input', { id: 'g-order', name: 'order', inputmode: 'numeric', autocomplete: 'off', 'aria-describedby': 'g-order-err g-order-hint' }) as HTMLInputElement;
  fields.set('g-order', orderInput);
  const radios = new Map<GroupStatus, HTMLInputElement>();
  const radioLabels: HTMLElement[] = [];
  for (const status of groupStatuses) {
    const input = el('input', { type: 'radio', name: 'group-status', id: `g-status-${status}`, value: status }) as HTMLInputElement;
    radios.set(status, input);
    radioLabels.push(el('label', { class: 'radio', for: `g-status-${status}` }, input, el('span', {}, groupStatusLabel[status], el('span', { class: 'muted' }, ` ${groupStatusText[status]}`))));
  }
  fields.set('g-status-visible', radios.get('visible')!);
  let slugTouched = false;
  const slugInput = isNew
    ? (el('input', { id: 'g-slug', name: 'slug', autocomplete: 'off', spellcheck: 'false', maxlength: String(SLUG_MAX), 'aria-describedby': 'g-slug-err g-slug-hint' }) as HTMLInputElement)
    : undefined;
  if (slugInput) fields.set('g-slug', slugInput);

  // --- Image (one slot) -----------------------------------------------------------------------------------
  let image: GroupFormImage | null = null;
  let upload: { controller: AbortController; percent: number; file: string } | undefined;
  let uploadMessage = '';
  let preview: string | undefined;
  const imageBox = el('div', { class: 'slots group-image' });
  const altInputs = new Map<'de' | 'en', HTMLInputElement>();
  const fileInput = el('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', class: 'visually-hidden', tabindex: '-1', 'aria-hidden': 'true' }) as HTMLInputElement;

  function altField(lang: 'de' | 'en', current: GroupFormImage): HTMLElement {
    const id = groupFieldId(`image.alt.${lang}`);
    const input = el('input', { id, name: `alt-${lang}`, autocomplete: 'off', lang: lang === 'en' ? 'en' : undefined, 'aria-describedby': `${id}-err g-alt-hint` }) as HTMLInputElement;
    input.value = current.alt[lang];
    input.addEventListener('input', () => {
      if (image) image = { ...image, alt: { ...image.alt, [lang]: input.value } };
      update();
    });
    altInputs.set(lang, input);
    fields.set(id, input);
    return el('div', { class: 'field' }, el('label', { for: id }, lang === 'de' ? groupText.altDe : groupText.altEn), input, errSpan(id));
  }

  function renderImage(): void {
    altInputs.clear();
    for (const key of ['g-alt-de', 'g-alt-en']) {
      fields.delete(key);
      errSpans.delete(key);
    }
    const slotButton = (label: string, onclick: () => void) => el('button', { type: 'button', class: 'btn btn-secondary btn-small', onclick }, label);
    let body: Child[];
    if (upload) {
      body = [
        el('p', { class: 'file-name small' }, upload.file),
        el('progress', { max: '100', value: String(Math.round(upload.percent)), 'aria-label': upload.file }),
        el('p', { class: 'small' }, groupText.uploading(upload.percent)),
        el('div', { class: 'slot-actions' }, slotButton(groupText.cancelUpload, () => upload?.controller.abort())),
      ];
    } else if (image && saved) {
      const src = preview ?? smallImageUrl(saved.slug, image);
      body = [
        el('div', { class: 'preview' }, el('img', { src, alt: '', width: String(image.width), height: String(image.height), decoding: 'async' })),
        el('div', { class: 'slot-actions' }, slotButton(groupText.replaceImage, () => chooseFile()), slotButton(groupText.removeImage, () => removeImage())),
        altField('de', image),
        altField('en', image),
        el('span', { class: 'hint', id: 'g-alt-hint' }, groupText.altHint),
      ];
    } else {
      body = [el('div', { class: 'drop' }, slotButton(groupText.chooseImage, () => chooseFile()))];
    }
    const slot = el('div', { class: `slot image-slot ${upload ? 'uploading' : image ? 'stored' : 'empty'}`, id: 'g-image', tabindex: '-1' }, ...body, uploadMessage ? el('p', { class: 'field-error', role: 'alert' }, uploadMessage) : null, errSpan('g-image'));
    fields.set('g-image', slot);
    fill(imageBox, slot);
    markErrors();
  }

  function chooseFile(): void {
    fileInput.value = '';
    fileInput.click();
  }

  function removeImage(): void {
    image = null;
    if (preview) URL.revokeObjectURL(preview);
    preview = undefined;
    errors = errors.filter((e) => !e.path.startsWith('image'));
    renderImage();
    renderSummary(false);
    update();
  }

  async function uploadFile(file: File): Promise<void> {
    if (!saved) return;
    uploadMessage = '';
    const bytes = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
    const check = checkImageFile(file, bytes);
    if (!check.ok) {
      uploadMessage = check.message;
      renderImage();
      return;
    }
    const controller = new AbortController();
    upload = { controller, percent: 0, file: file.name };
    renderImage();
    update();
    const finish = (message = '') => {
      upload = undefined;
      uploadMessage = message;
      renderImage();
      update();
    };
    try {
      const resized = await resizeImage(file, check.type as UploadType);
      if (controller.signal.aborted) return finish();
      const grant = await requestGroupImageUpload(ctx.token, saved.slug, { contentType: resized.type, bytes: file.size });
      if (controller.signal.aborted) return finish();
      if (!grant.ok) return finish(grant.status === 400 || grant.status === 404 ? imageText.refused(grant.code) : groupText.uploadFailed);
      const total = resized.variants.l.size + resized.variants.s.size;
      let done = 0;
      for (const target of grant.data.uploads) {
        const blob = resized.variants[target.variant];
        if (blob.size > grant.data.maxBytes) return finish(imageText.size(blob.size));
        const outcome = await uploadVariant(
          target.url,
          target.fields,
          blob,
          (loaded) => {
            if (!upload) return;
            upload.percent = ((done + loaded) / total) * 100;
            const bar = imageBox.querySelector('progress') as HTMLProgressElement | null;
            if (bar) bar.value = Math.round(upload.percent);
          },
          controller.signal,
        );
        if (outcome === 'aborted') return finish();
        if (outcome === 'failed') return finish(groupText.uploadFailed);
        done += blob.size;
      }
      const alt = image ? { ...image.alt } : { de: '', en: '' };
      image = { kind: 'new', id: grant.data.imageId, ext: grant.data.ext, width: resized.width, height: resized.height, alt };
      if (preview) URL.revokeObjectURL(preview);
      preview = URL.createObjectURL(resized.variants.s);
      finish();
      altInputs.get('de')?.focus();
    } catch (error) {
      if (error instanceof Unauthorized) {
        finish();
        sessionExpired();
        return;
      }
      finish(imageText.format);
    }
  }

  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (file) void uploadFile(file);
  });

  // --- Read and write the form ----------------------------------------------------------------------------
  const value = (key: string) => texts.get(key)!.value;
  const textPair = (key: TextKey) => ({ de: value(`${key}.de`), en: value(`${key}.en`) });
  const readForm = (): GroupForm => ({
    status: groupStatuses.find((s) => radios.get(s)!.checked) ?? 'visible',
    order: orderInput.value,
    slug: slugInput ? slugInput.value : saved!.slug,
    name: textPair('name'),
    short: textPair('short'),
    description: textPair('description'),
    seoTitle: textPair('seoTitle'),
    seoDescription: textPair('seoDescription'),
    image,
  });
  const setForm = (form: GroupForm) => {
    for (const s of groupStatuses) radios.get(s)!.checked = s === form.status;
    orderInput.value = form.order;
    if (slugInput) slugInput.value = form.slug;
    for (const key of ['name', 'short', 'description', 'seoTitle', 'seoDescription'] as const) {
      for (const lang of ['de', 'en'] as const) texts.get(`${key}.${lang}`)!.value = form[key][lang];
    }
    image = form.image;
    renderImage();
  };
  const dirty = () => !sameGroupForm(readForm(), baseForm());

  // --- Head, notices, error summary -----------------------------------------------------------------------
  const h1 = el('h1', { id: 'h-ged', tabindex: '-1' });
  const headExtra = el('span', { class: 'head-extra' });
  const renderHead = () => {
    h1.textContent = saved ? saved.name.de : groupText.newTitle;
    fill(
      headExtra,
      saved ? groupPill(saved.status) : null,
      saved && saved.status === 'visible' ? el('a', { class: 'small', href: shopPath(saved.slug), target: '_blank', rel: 'noopener' }, groupText.viewInShop) : null,
    );
  };
  const topSlot = el('div', { class: 'editor-notices' });
  const setTop = (key: string, node: HTMLElement | null) => {
    if (node) top.set(key, node);
    else top.delete(key);
    fill(topSlot, ...top.values());
  };
  const summarySlot = el('div', {});

  function markErrors(): void {
    for (const node of fields.values()) node.removeAttribute('aria-invalid');
    for (const span of errSpans.values()) span.textContent = '';
    for (const e of errors) {
      const id = groupFieldId(e.path);
      const node = fields.get(id);
      if (node && node.id !== 'g-image') node.setAttribute('aria-invalid', 'true');
      const span = errSpans.get(id);
      if (span) span.textContent = span.textContent ? `${span.textContent} ${e.message}` : e.message;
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
      el('h2', {}, `Speichern geht noch nicht. Bitte korrigier ${errors.length === 1 ? '1 Angabe' : `${errors.length} Angaben`}:`),
      el(
        'ul',
        {},
        ...errors.map((e) => {
          const id = groupFieldId(e.path);
          return el(
            'li',
            {},
            el(
              'a',
              {
                href: `#${id}`,
                onclick: (event: Event) => {
                  event.preventDefault();
                  fields.get(id)?.focus();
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
    markErrors();
    renderSummary(focus);
  }

  // --- Save bar -------------------------------------------------------------------------------------------
  const stateLine = el('p', { class: 'save-state', role: 'status' });
  const reason = el('span', { class: 'small save-why', id: 'g-save-why' });
  const discardButton = button(groupText.discard, 'secondary', () => discard());
  const primary = button(groupText.save, 'primary', () => void save(), { 'aria-describedby': 'g-save-why' });
  const saveBar = el('div', { class: 'save-bar' }, el('div', { class: 'wrap' }, el('div', { class: 'save-left' }, stateLine, reason), el('div', { class: 'buttons' }, discardButton, primary)));

  function update(): void {
    const changed = dirty();
    const state = blocked || failed ? 'failed' : changed ? 'dirty' : savedAt ? 'saved' : 'clean';
    stateLine.className = `save-state ${state === 'clean' ? '' : state}`.trim();
    const text =
      !saved && state === 'clean'
        ? groupText.newState
        : state === 'failed'
          ? groupText.stateFailed
          : state === 'dirty'
            ? groupText.stateDirty
            : state === 'saved' && savedAt
              ? groupText.stateSaved(swissTime(savedAt))
              : groupText.stateClean;
    fill(stateLine, el('span', { class: 'dot', 'aria-hidden': 'true' }), text);
    const waiting = upload ? groupText.uploadWait : '';
    const disabled = saving || blocked || !changed || waiting !== '';
    primary.textContent = saving ? groupText.saving : groupText.save;
    if (disabled) primary.setAttribute('aria-disabled', 'true');
    else primary.removeAttribute('aria-disabled');
    reason.textContent = waiting || (!changed && !saving ? groupText.noChanges : '');
    reason.classList.toggle('visually-hidden', waiting === '');
    if (changed && !saving) discardButton.removeAttribute('hidden');
    else discardButton.setAttribute('hidden', '');
    for (const [key, counter] of counters) {
      const field = key.split('.')[0] as TextKey;
      const max = maxOf[field] ?? 0;
      const length = texts.get(key)!.value.trim().length;
      counter.textContent = `${length} / ${max}`;
      counter.classList.toggle('over', length > max);
    }
  }

  // --- Actions --------------------------------------------------------------------------------------------
  function discard(): void {
    upload?.controller.abort();
    uploadMessage = '';
    if (preview) URL.revokeObjectURL(preview);
    preview = undefined;
    setForm(baseForm());
    slugTouched = false;
    showErrors([], false);
    failed = false;
    setTop('failed', null);
    update();
  }

  function sessionExpired(): void {
    failed = true;
    setTop(
      'session',
      notice(
        'error',
        groupText.sessionTitle,
        undefined,
        button(groupText.sessionButton, 'primary', () => {
          leaveGroups();
          ctx.login();
        }),
      ),
    );
    update();
  }

  function conflictNotice(): HTMLElement {
    return notice(
      'error',
      groupText.conflictTitle,
      groupText.conflictText,
      el('br'),
      button(groupText.conflictReload, 'secondary', () => {
        leaveGroups();
        void showGroupEditor(ctx, saved!.slug);
      }),
    );
  }

  function goneNotice(): HTMLElement {
    return notice('error', groupText.goneTitle, groupText.goneText, el('br'), link(GROUPS_PATH, ctx.navigate, { class: 'btn btn-secondary' }, groupText.back));
  }

  async function save(): Promise<void> {
    if (primary.getAttribute('aria-disabled') === 'true') return;
    const sent = readForm();
    const check = checkGroupForm(sent, saved);
    if (!check.ok) {
      showErrors(check.errors);
      return;
    }
    showErrors([], false);
    for (const key of ['failed', 'session', 'stale', 'leave']) setTop(key, null);
    saving = true;
    update();
    let result: Awaited<ReturnType<typeof updateGroup>>;
    try {
      result = saved ? await updateGroup(ctx.token, saved.slug, version, check.body) : await createGroup(ctx.token, check.body);
    } catch (error) {
      saving = false;
      if (error instanceof Unauthorized) {
        sessionExpired();
        return;
      }
      throw error;
    }
    saving = false;
    if (result.ok && !saved) {
      const group = result.data.group;
      leaveGroups();
      ctx.replacePath(groupPath(group.slug));
      groupEditorPage(ctx, group, versionFromEtag(result.etag, group.version), EMPTY_LOG, true);
      return;
    }
    if (result.ok && saved) {
      saved = result.data.group;
      version = versionFromEtag(result.etag, saved.version);
      savedAt = new Date();
      failed = false;
      if (sameGroupForm(readForm(), sent)) {
        const keep = preview;
        preview = undefined;
        setForm(groupFormFromGroup(saved));
        if (keep && image) preview = keep;
        else if (keep) URL.revokeObjectURL(keep);
        renderImage();
      }
      renderHead();
      if (!result.data.publish.ok) setTop('stale', notice('error', groupText.staleTitle, groupText.staleText));
      update();
      void loadLog();
      return;
    }
    if (result.ok) return;
    const code = result.error?.code ?? result.code;
    const special = result.status === 400 ? groupErrorText(code) : undefined;
    if (special?.field) {
      showErrors([{ path: special.field, kind: 'invalid_product', label: groupText.address, message: special.message }]);
    } else if (special) {
      failed = true;
      setTop('failed', notice('error', groupText.saveFailedTitle, special.message));
    } else if (result.status === 400 && (code === 'invalid_group' || code === 'group_not_listable' || code === 'invalid_image') && result.error?.fields?.length) {
      showErrors(groupFieldErrors(result.error.fields, code, check.body));
    } else if (result.status === 409) {
      blocked = true;
      setTop('conflict', conflictNotice());
    } else if (result.status === 404 && saved) {
      blocked = true;
      setTop('gone', goneNotice());
    } else {
      failed = true;
      setTop('failed', notice('error', groupText.saveFailedTitle, result.status === 400 ? groupText.rejectedText : groupText.saveFailedText));
    }
    update();
    if (errors.length === 0) (topSlot.querySelector('.notice') as HTMLElement | null)?.focus();
  }

  // --- Delete ---------------------------------------------------------------------------------------------
  const deleteArea = el('div', { class: 'delete-area' });
  function showDeleteButton(focus = false, message?: HTMLElement): void {
    const start = button(groupText.deleteButton, 'danger', () => showDeleteConfirm());
    fill(deleteArea, message ?? null, el('p', { class: 'small muted' }, groupText.deleteHint), start);
    if (focus) (message ?? start).focus();
  }
  function showDeleteConfirm(): void {
    if (!saved) return;
    const group = saved;
    const c = groupDeleteConfirm(group);
    const question = el('p', { id: 'gdel-t', tabindex: '-1' }, el('b', {}, c.title), el('br'), el('span', { class: 'small' }, c.text));
    const failure = el('p', { class: 'field-error', role: 'alert' });
    const no = button(groupText.deleteNo, 'secondary', () => showDeleteButton(true));
    const yes = button(groupText.deleteYes, 'danger', () => {
      yes.setAttribute('disabled', '');
      no.setAttribute('disabled', '');
      void guarded(ctx, async () => {
        const result = await deleteGroup(ctx.token, group.slug, version);
        if (result.ok) {
          flash = { kind: 'neutral', title: `«${group.name.de}» ist gelöscht.`, text: 'Die Gruppe ist nicht mehr im Shop.' };
          leaveGroups();
          ctx.navigate(GROUPS_PATH);
          return;
        }
        const code = result.error?.code ?? result.code;
        if (result.status === 400 && code === 'group_not_empty') {
          const text = notEmptyText(notEmptyProducts(result.error?.products));
          const box = notice('error', text.title, text.text);
          box.setAttribute('tabindex', '-1');
          showDeleteButton(true, box);
        } else if (result.status === 409) {
          blocked = true;
          setTop('conflict', conflictNotice());
          showDeleteButton();
          update();
        } else if (result.status === 404) {
          blocked = true;
          setTop('gone', goneNotice());
          showDeleteButton();
          update();
        } else {
          failure.textContent = groupText.deleteFailed;
          yes.removeAttribute('disabled');
          no.removeAttribute('disabled');
        }
      });
    });
    fill(deleteArea, el('div', { class: 'confirm danger', role: 'group', 'aria-labelledby': 'gdel-t' }, question, el('div', { class: 'buttons' }, yes, no), failure));
    question.focus();
  }

  // --- Change log -----------------------------------------------------------------------------------------
  const logList = el('div', { class: 'log' });
  function renderLog(entries: ApiResult<{ entries: GroupLogEntry[] }>): void {
    if (!entries.ok) {
      fill(logList, el('p', { class: 'small muted' }, groupText.logError));
      return;
    }
    if (entries.data.entries.length === 0) {
      fill(logList, el('p', { class: 'small muted' }, groupText.logEmpty));
      return;
    }
    fill(
      logList,
      el(
        'ul',
        { class: 'product-log' },
        ...entries.data.entries.map((entry) => {
          const line = groupLogLine(entry, ctx.me);
          return el('li', {}, el('span', { class: 'mono when' }, line.when), el('span', { class: 'who' }, line.who), el('span', { class: 'what' }, line.what));
        }),
      ),
    );
  }
  async function loadLog(): Promise<void> {
    if (!saved) return;
    try {
      renderLog(await groupHistory(ctx.token, saved.slug));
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
      const question = el('p', { id: 'gleave-t', tabindex: '-1' }, el('b', {}, groupText.leaveTitle), el('br'), el('span', { class: 'small' }, leaveText(path)));
      setTop(
        'leave',
        el(
          'div',
          { class: 'confirm', role: 'group', 'aria-labelledby': 'gleave-t' },
          question,
          el(
            'div',
            { class: 'buttons' },
            button(groupText.leaveStay, 'primary', () => {
              setTop('leave', null);
              before?.focus();
            }),
            button(groupText.leaveGo, 'secondary', () => {
              setTop('leave', null);
              leaveGroups();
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
      upload?.controller.abort();
      if (preview) URL.revokeObjectURL(preview);
      preview = undefined;
    },
  };

  // --- Assemble -------------------------------------------------------------------------------------------
  const addressField = slugInput
    ? el(
        'div',
        { class: 'field' },
        el('label', { for: 'g-slug' }, groupText.address),
        el('div', { class: 'prefix' }, el('span', {}, groupText.addressPrefix), slugInput),
        errSpan('g-slug'),
        el('span', { class: 'hint', id: 'g-slug-hint' }, groupText.addressNewHint),
      )
    : el(
        'div',
        { class: 'field' },
        el('span', { class: 'label' }, groupText.address),
        el('span', { class: 'slug' }, 'digitaluniverse.ch/de/shop/', el('b', {}, saved!.slug), '/'),
        el('span', { class: 'hint' }, groupText.addressHint),
      );
  const statusCard = el(
    'div',
    { class: 'card stack', 'aria-labelledby': 'h-gst' },
    el('h2', { id: 'h-gst' }, groupText.sectionStatus),
    el('fieldset', { 'aria-describedby': 'g-status-hint' }, el('legend', {}, groupText.statusLegend), ...radioLabels),
    el('p', { class: 'small muted', id: 'g-status-hint' }, groupText.statusHint),
    el('div', { class: 'field' }, el('label', { for: 'g-order' }, groupText.order), orderInput, errSpan('g-order'), el('span', { class: 'hint', id: 'g-order-hint' }, groupText.orderHint)),
    el('hr', { class: 'sep' }),
    addressField,
  );
  const imageCard = el(
    'div',
    { class: 'card stack', 'aria-labelledby': 'h-gimg' },
    el('div', {}, el('h2', { id: 'h-gimg' }, groupText.sectionImage), el('p', { class: 'small muted' }, groupText.imageLead)),
    isNew ? el('p', { class: 'small' }, groupText.imageAfterCreate) : imageBox,
    fileInput,
  );
  const textsCard = el(
    'div',
    { class: 'card stack', 'aria-labelledby': 'h-gtxt' },
    el('h2', { id: 'h-gtxt' }, groupText.sectionTexts),
    el('div', { class: 'pair-head', 'aria-hidden': 'true' }, el('span', { class: 'label' }, groupText.german), el('span', { class: 'label' }, groupText.english)),
    ...pair('name'),
    ...pair('short'),
    ...pair('description'),
  );
  const seoCard = el(
    'div',
    { class: 'card stack', 'aria-labelledby': 'h-gseo' },
    el('h2', { id: 'h-gseo' }, groupText.sectionSeo),
    el('p', { class: 'small muted' }, groupText.seoLead),
    ...pair('seoTitle'),
    ...pair('seoDescription'),
  );
  const deleteCard = isNew ? null : el('div', { class: 'card stack', 'aria-labelledby': 'h-gdel' }, el('h2', { id: 'h-gdel', class: 'h-small' }, groupText.sectionDelete), deleteArea);
  const logCard = isNew ? null : el('div', { class: 'card stack', 'aria-labelledby': 'h-glog' }, el('h2', { id: 'h-glog' }, groupText.sectionLog), logList);

  setForm(baseForm());
  for (const node of [orderInput, ...texts.values(), ...radios.values(), ...(slugInput ? [slugInput] : [])]) {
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

  renderHead();
  if (!isNew) showDeleteButton();
  renderLog(history);
  if (created) void loadLog();
  update();

  ctx.show(
    el(
      'section',
      { class: 'editor group-editor', 'aria-labelledby': 'h-ged' },
      el('p', { class: 'back' }, link(GROUPS_PATH, ctx.navigate, { class: 'small' }, groupText.back)),
      el('div', { class: 'head-row editor-head' }, h1, headExtra),
      topSlot,
      summarySlot,
      el('div', { class: 'detail product-detail' }, el('div', { class: 'editor-main' }, imageCard, textsCard, seoCard, logCard), el('aside', { class: 'editor-aside' }, statusCard, deleteCard)),
      saveBar,
    ),
  );
  if (isNew) texts.get('name.de')!.focus();
  else if (created) h1.focus();
}

