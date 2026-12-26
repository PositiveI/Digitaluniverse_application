// Admin page «Gruppen» (Artikelgruppen): German texts and the pure logic of list and editor (/admin/gruppen,
// /admin/gruppen/<slug>, /admin/gruppen/neu). No DOM here: site/src/scripts/admin/groups-views.ts builds the
// page from these values with textContent only (AD-21). The rules come from shared/src/groups.ts, the same
// check the API runs; www-only rules (PLATZHALTER) come back from the API as group_not_listable.
import { formatDateTime } from '../../shared/src/dates.ts';
import { checkGroupInput, GROUP_LIMITS, groupStatuses, type GroupStatus, type StoredGroup } from '../../shared/src/groups.ts';
import { PLACEHOLDER_MARKER, type ImageExt, type Lang, type StoredImage } from '../../shared/src/products.ts';
import {
  actorName,
  groupPath,
  logLine,
  paragraphsToText,
  slugMessage,
  smallImageUrl,
  textToParagraphs,
  type AdminUser,
  type FieldError,
  type LogLine,
  type ProductLogEntry,
} from './admin';

/** GET /api/admin/groups: every group (incl. hidden) by order, with the number of its products. */
export interface AdminGroup extends StoredGroup {
  readonly productCount: number;
}

export interface GroupList {
  readonly groups: readonly AdminGroup[];
  readonly revision: number;
  readonly publishedRevision: number;
  readonly deleted: ReadonlyArray<{ readonly slug: string; readonly by: string; readonly at: string }>;
}

/** One entry of GET /api/admin/groups/{slug}/history (newest first). */
export interface GroupLogEntry {
  readonly at: string;
  readonly action: 'create' | 'update' | 'delete' | 'seed';
  readonly by: string;
  readonly fromVersion?: number;
  readonly toVersion?: number;
  readonly changed?: readonly string[];
}

/** POST (with slug, without image) and PUT (without slug, with image) of /api/admin/groups. */
export interface GroupBody {
  readonly slug?: string;
  readonly order?: number;
  readonly status: GroupStatus;
  readonly name: Record<Lang, string>;
  readonly short: Record<Lang, string>;
  readonly description: Record<Lang, string[]>;
  readonly seoTitle: Record<Lang, string>;
  readonly seoDescription: Record<Lang, string>;
  readonly image?: StoredImage | null;
}

export const groupText = {
  title: 'Gruppen',
  lead: 'Der Shop zeigt auf der Startseite nur die sichtbaren Gruppen als Kacheln. Jede Gruppe hat eine eigene Seite mit ihren Artikeln. Was du speicherst, ist sofort live.',
  columns: ['Reihenfolge', 'Bild', 'Gruppe', 'Artikel', 'Status', 'Geändert'],
  create: '+ Gruppe anlegen',
  empty: 'Noch keine Gruppen.',
  emptyText: 'Ohne sichtbare Gruppe zeigt die Shop-Startseite einen Hinweis statt Kacheln.',
  loadErrorList: 'Die Gruppen lassen sich gerade nicht laden.',
  loadErrorGroup: 'Diese Gruppe lässt sich gerade nicht laden.',
  loadErrorText: 'Prüf die Verbindung und lade die Seite neu.',
  reload: 'Neu laden',
  back: '← Alle Gruppen',
  notFound: 'Diese Gruppe gibt es nicht (mehr).',
  newTitle: 'Neue Gruppe',
  newState: 'Neu · noch nicht gespeichert',
  viewInShop: 'Im Shop ansehen ↗',
  deletedTitle: 'Gelöscht',
  deletedLead: 'Diese Gruppen sind gelöscht und nicht mehr im Shop.',
  sectionTexts: 'Texte',
  sectionSeo: 'Suchmaschinen (optional)',
  seoLead: 'Leer lassen: Der Seitentitel kommt aus dem Namen, die Beschreibung aus dem Kurztext.',
  sectionImage: 'Bild',
  imageLead: 'Ein Bild für Kachel und Gruppenseite. JPG, PNG oder WebP, höchstens 10 MB. Ohne Bild zeigt die Kachel ein Symbol.',
  imageAfterCreate: 'Das Bild kannst du nach dem ersten Speichern hinzufügen.',
  sectionStatus: 'Status und Reihenfolge',
  sectionDelete: 'Gruppe löschen',
  sectionLog: 'Änderungsprotokoll',
  german: 'Deutsch',
  english: 'Englisch',
  name: 'Name',
  short: 'Kurztext',
  shortHint: 'Ein Satz für die Kachel auf der Shop-Startseite.',
  description: 'Beschreibung',
  descriptionHint: 'Optional. Absätze mit einer leeren Zeile trennen.',
  seoTitle: 'SEO-Titel',
  seoDescription: 'Meta-Description',
  order: 'Reihenfolge',
  orderHint: 'Kleinere Zahl steht weiter vorne. Leer lassen: ans Ende.',
  statusLegend: 'Status im Shop',
  statusHint: 'Verborgene Gruppen haben keine Kachel und keine Seite im Shop.',
  address: 'Adresse im Shop',
  addressPrefix: '/shop/',
  addressNewHint: 'Wird aus dem Namen vorgeschlagen. Nach dem Speichern bleibt sie fest, in beiden Sprachen gleich.',
  addressHint: 'Fest seit dem Anlegen, damit Links gültig bleiben.',
  altDe: 'Bildbeschreibung Deutsch',
  altEn: 'Bildbeschreibung Englisch',
  altHint: 'Was zeigt das Bild? Für Screenreader und wenn das Bild nicht lädt.',
  chooseImage: 'Bild auswählen',
  replaceImage: 'Ersetzen',
  removeImage: 'Entfernen',
  cancelUpload: 'Hochladen abbrechen',
  uploading: (percent: number) => `Wird hochgeladen … ${Math.round(percent)} %`,
  uploadFailed: 'Hochladen fehlgeschlagen. Versuch es nochmals oder wähl ein anderes Bild.',
  uploadWait: 'Warte, bis das Bild hochgeladen ist.',
  save: 'Speichern und veröffentlichen',
  saving: 'Wird gespeichert …',
  discard: 'Änderungen verwerfen',
  noChanges: 'Es gibt nichts zu speichern.',
  stateClean: 'Gespeichert',
  stateDirty: 'Ungespeicherte Änderungen',
  stateSaved: (at: string) => `Gespeichert um ${at}`,
  stateFailed: 'Nicht gespeichert',
  conflictTitle: 'Diese Gruppe wurde inzwischen geändert, wohl in einem anderen Tab.',
  conflictText: 'Deine Änderungen hier sind nicht gespeichert. Lade die Gruppe neu und trag sie nochmals ein.',
  conflictReload: 'Gruppe neu laden',
  goneTitle: 'Diese Gruppe gibt es nicht mehr.',
  goneText: 'Sie wurde in einem anderen Tab gelöscht. Deine Änderungen sind nicht gespeichert.',
  saveFailedTitle: 'Nicht gespeichert.',
  saveFailedText: 'Die Verwaltung erreicht den Server nicht. Deine Änderungen bleiben hier; versuch es nochmals.',
  rejectedText: 'Die Verwaltung hat die Angaben nicht angenommen. Lade die Gruppe neu und versuch es nochmals.',
  groupsFull: `Der Shop hat schon ${GROUP_LIMITS.groups} Gruppen. Lösche zuerst eine, bevor du eine neue anlegst.`,
  staleTitle: 'Der Shop zeigt noch den alten Stand.',
  staleText: 'Gespeichert ist alles; nur die Datei für den Shop liess sich nicht schreiben. Unter «Artikel» kannst du erneut veröffentlichen.',
  sessionTitle: 'Deine Sitzung ist abgelaufen. Nichts ist gespeichert.',
  sessionButton: 'Neu anmelden',
  leaveTitle: 'Du hast ungespeicherte Änderungen.',
  leaveStay: 'Hier bleiben',
  leaveGo: 'Verwerfen und wechseln',
  deleteHint: 'Löschen geht nur, wenn kein Artikel mehr in der Gruppe ist. Nur vorübergehend weg? Stell den Status auf «Verborgen».',
  deleteButton: 'Gruppe löschen …',
  deleteYes: 'Ja, löschen',
  deleteNo: 'Abbrechen',
  deleteFailed: 'Das Löschen hat nicht geklappt. Versuch es nochmals.',
  logEmpty: 'Noch keine Einträge.',
  logError: 'Das Protokoll lässt sich gerade nicht laden.',
  view: 'Ansehen ↗',
} as const;

export const groupStatusLabel: Readonly<Record<GroupStatus, string>> = { visible: 'Sichtbar', hidden: 'Verborgen' };
export const groupStatusText: Readonly<Record<GroupStatus, string>> = {
  visible: 'Kachel auf der Shop-Startseite und eigene Seite.',
  hidden: 'Nicht im Shop. Die Zuordnung der Artikel bleibt.',
};

/** The image of the form: the stored one (by id) or one just uploaded and not saved yet. */
export interface GroupFormImage {
  readonly kind: 'stored' | 'new';
  readonly id: string;
  readonly ext: ImageExt;
  readonly width: number;
  readonly height: number;
  readonly alt: Record<Lang, string>;
}

/** What the editor fields hold (raw text as typed). */
export interface GroupForm {
  readonly status: GroupStatus;
  /** Order as typed; '' = at the end (new group) or unchanged. */
  readonly order: string;
  readonly slug: string;
  readonly name: Record<Lang, string>;
  readonly short: Record<Lang, string>;
  readonly description: Record<Lang, string>;
  readonly seoTitle: Record<Lang, string>;
  readonly seoDescription: Record<Lang, string>;
  readonly image: GroupFormImage | null;
}

const pair = (r: Record<Lang, string>): Record<Lang, string> => ({ de: r.de, en: r.en });
const trimPair = (r: Record<Lang, string>): Record<Lang, string> => ({ de: r.de.trim(), en: r.en.trim() });

export function groupFormFromGroup(group: StoredGroup): GroupForm {
  return {
    status: group.status,
    order: String(group.order),
    slug: group.slug,
    name: pair(group.name),
    short: pair(group.short),
    description: { de: paragraphsToText(group.description.de), en: paragraphsToText(group.description.en) },
    seoTitle: pair(group.seoTitle),
    seoDescription: pair(group.seoDescription),
    image: group.image ? { kind: 'stored', id: group.image.id, ext: group.image.ext, width: group.image.width, height: group.image.height, alt: pair(group.image.alt) } : null,
  };
}

/** Form of /admin/gruppen/neu: empty, «Sichtbar», at the end. */
export function emptyGroupForm(): GroupForm {
  const none = { de: '', en: '' };
  return { status: 'visible', order: '', slug: '', name: none, short: none, description: none, seoTitle: none, seoDescription: none, image: null };
}

function normalized(form: GroupForm) {
  return {
    status: form.status,
    order: form.order.trim(),
    slug: form.slug.trim(),
    name: trimPair(form.name),
    short: trimPair(form.short),
    description: { de: textToParagraphs(form.description.de), en: textToParagraphs(form.description.en) },
    seoTitle: trimPair(form.seoTitle),
    seoDescription: trimPair(form.seoDescription),
    image: form.image ? [form.image.id, trimPair(form.image.alt)] : null,
  };
}

/** Same content (spaces around texts and extra blank lines do not count as a change). */
export function sameGroupForm(a: GroupForm, b: GroupForm): boolean {
  return JSON.stringify(normalized(a)) === JSON.stringify(normalized(b));
}

/** The order as typed: a whole number 0 to 100000, '' = none. */
export function parseGroupOrder(text: string): { ok: true; value?: number } | { ok: false } {
  const t = text.trim();
  if (t === '') return { ok: true };
  if (!/^\d{1,6}$/.test(t) || Number(t) > GROUP_LIMITS.orderMax) return { ok: false };
  return { ok: true, value: Number(t) };
}

/** The body of a form: POST with slug and without image (new group), PUT with image and without slug. */
export function groupFormBody(form: GroupForm, group: StoredGroup | undefined): GroupBody {
  const order = parseGroupOrder(form.order);
  const common = {
    ...(order.ok && order.value !== undefined ? { order: order.value } : {}),
    status: form.status,
    name: trimPair(form.name),
    short: trimPair(form.short),
    description: { de: textToParagraphs(form.description.de), en: textToParagraphs(form.description.en) },
    seoTitle: trimPair(form.seoTitle),
    seoDescription: trimPair(form.seoDescription),
  };
  if (!group) return { slug: form.slug.trim(), ...common };
  const image = form.image ? { id: form.image.id, ext: form.image.ext, width: form.image.width, height: form.image.height, alt: trimPair(form.image.alt) } : null;
  return { ...common, image };
}

const langName: Record<Lang, string> = { de: 'Deutsch', en: 'Englisch' };
const langAdverb: Record<Lang, string> = { de: 'auf Deutsch', en: 'auf Englisch' };
const fieldNames: Record<string, string> = {
  name: groupText.name,
  short: groupText.short,
  description: groupText.description,
  seoTitle: groupText.seoTitle,
  seoDescription: groupText.seoDescription,
};

/** Label of a field path in the error summary («SEO-Titel Englisch», «Bildbeschreibung Deutsch»). */
export function groupFieldLabel(path: string): string {
  const text = /^(name|short|description|seoTitle|seoDescription)\.(de|en)$/.exec(path);
  if (text) return `${fieldNames[text[1]]} ${langName[text[2] as Lang]}`;
  const alt = /^image\.alt\.(de|en)$/.exec(path);
  if (alt) return alt[1] === 'de' ? groupText.altDe : groupText.altEn;
  if (path.startsWith('image')) return groupText.sectionImage;
  if (path === 'order') return groupText.order;
  if (path === 'status') return groupText.statusLegend;
  if (path === 'slug') return groupText.address;
  return path;
}

/** Element id of the field of a path. */
export function groupFieldId(path: string): string {
  const text = /^(name|short|description|seoTitle|seoDescription)\.(de|en)$/.exec(path);
  if (text) return `g-${text[1]}-${text[2]}`;
  const alt = /^image\.alt\.(de|en)$/.exec(path);
  if (alt) return `g-alt-${alt[1]}`;
  if (path === 'order') return 'g-order';
  if (path === 'status') return 'g-status-visible';
  if (path === 'slug') return 'g-slug';
  return 'g-image';
}

const MAX: Record<string, number> = {
  name: GROUP_LIMITS.name,
  short: GROUP_LIMITS.short,
  seoTitle: GROUP_LIMITS.seoTitle,
  seoDescription: GROUP_LIMITS.seoDescription,
};
const PLACEHOLDER_ON_WWW = `Der Text enthält ${PLACEHOLDER_MARKER}. Auf www geht das nur bei «Verborgen»: ersetz den Platzhalter oder wähl «Verborgen».`;

/** German text of a field error; `body` is the form as sent, so lengths can be named. */
export function groupFieldMessage(path: string, kind: 'invalid_group' | 'group_not_listable' | 'invalid_image', body?: Partial<GroupBody>): string {
  if (kind === 'group_not_listable') return PLACEHOLDER_ON_WWW;
  if (kind === 'invalid_image') return 'Das hochgeladene Bild ist kein gültiges Bild. Wähl ein anderes.';
  if (path === 'slug') return slugMessage(body?.slug ?? '');
  if (path === 'order') return `Gib eine ganze Zahl von 0 bis ${GROUP_LIMITS.orderMax} ein oder lass das Feld leer.`;
  if (path === 'status') return 'Wähl einen Status.';
  const text = /^(name|short|seoTitle|seoDescription)\.(de|en)$/.exec(path);
  if (text) {
    const field = text[1] as 'name' | 'short' | 'seoTitle' | 'seoDescription';
    const lang = text[2] as Lang;
    const value = body?.[field]?.[lang]?.trim() ?? '';
    if (value.length > MAX[field]) return `${fieldNames[field]} ist ${value.length} Zeichen lang. Erlaubt sind ${MAX[field]}.`;
    return field === 'name' ? `Gib den Namen ${langAdverb[lang]} ein.` : `Gib einen Kurztext ${langAdverb[lang]} ein.`;
  }
  const description = /^description\.(de|en)$/.exec(path);
  if (description) {
    const paragraphs = body?.description?.[description[1] as Lang] ?? [];
    if (paragraphs.length > GROUP_LIMITS.paragraphs) return `Die Beschreibung hat ${paragraphs.length} Absätze. Erlaubt sind ${GROUP_LIMITS.paragraphs}.`;
    const long = paragraphs.find((p) => p.length > GROUP_LIMITS.paragraph);
    if (long) return `Ein Absatz ist ${long.length} Zeichen lang. Erlaubt sind ${GROUP_LIMITS.paragraph} je Absatz.`;
    return 'Diese Beschreibung stimmt nicht.';
  }
  const alt = /^image\.alt\.(de|en)$/.exec(path);
  if (alt) return `Beschreib das Bild ${langAdverb[alt[1] as Lang]}.`;
  return 'Das Bild passt nicht zum gespeicherten Stand. Lade die Gruppe neu.';
}

export function groupFieldErrors(paths: readonly string[], kind: 'invalid_group' | 'group_not_listable' | 'invalid_image', body?: Partial<GroupBody>): FieldError[] {
  return [...new Set(paths)].map((path) => ({
    path,
    kind: kind === 'invalid_image' ? 'invalid_image' : kind === 'group_not_listable' ? 'product_not_listable' : 'invalid_product',
    label: groupFieldLabel(path),
    message: groupFieldMessage(path, kind, body),
  }));
}

export type GroupFormCheck = { readonly ok: true; readonly body: GroupBody } | { readonly ok: false; readonly errors: FieldError[]; readonly body: GroupBody };

/** Check before PUT (with the stored group) or POST (without), with the rules of the API (checkGroupInput). */
export function checkGroupForm(form: GroupForm, group?: StoredGroup): GroupFormCheck {
  const body = groupFormBody(form, group);
  const paths: string[] = [];
  if (!parseGroupOrder(form.order).ok) paths.push('order');
  const checked = checkGroupInput(group ? body : { ...body, image: null }, group);
  if (!checked.ok) paths.push(...checked.fields);
  const errors = groupFieldErrors(paths, 'invalid_group', body);
  return errors.length > 0 ? { ok: false, errors, body } : { ok: true, body };
}

/** Text of an API error that is not about one field. */
export function groupErrorText(code: string | undefined): { field?: string; message: string } | undefined {
  if (code === 'slug_taken') return { field: 'slug', message: 'Diese Adresse hat schon ein Artikel. Gruppe und Artikel teilen sich die Adressen im Shop; wähl eine andere.' };
  if (code === 'group_exists') return { field: 'slug', message: 'Diese Adresse hat schon eine andere Gruppe. Wähl eine andere.' };
  if (code === 'groups_full') return { message: groupText.groupsFull };
  return undefined;
}

/** «Die Gruppe enthält noch 2 Artikel: «A», «B». Nimm sie zuerst aus der Gruppe …» (API 400 group_not_empty). */
export function notEmptyText(products: ReadonlyArray<{ readonly name: string }>): { title: string; text: string } {
  const names = products.map((p) => `«${p.name}»`).join(', ');
  const count = products.length === 1 ? '1 Artikel' : `${products.length} Artikel`;
  return {
    title: 'Die Gruppe ist nicht leer.',
    text: `Sie enthält noch ${count}${names ? `: ${names}` : ''}. Nimm die Gruppe zuerst bei diesen Artikeln heraus (Artikel bearbeiten, Häkchen bei der Gruppe entfernen) oder stell sie auf «Verborgen».`,
  };
}

/** The products of a group_not_empty answer, or [] when the answer does not name them. */
export function notEmptyProducts(product: unknown): Array<{ slug: string; name: string }> {
  if (!Array.isArray(product)) return [];
  return product.filter(
    (p): p is { slug: string; name: string } => typeof p === 'object' && p !== null && typeof (p as Record<string, unknown>).slug === 'string' && typeof (p as Record<string, unknown>).name === 'string',
  );
}

export function groupDeleteConfirm(group: Pick<StoredGroup, 'name' | 'image'>): { title: string; text: string } {
  return {
    title: `«${group.name.de}» löschen?`,
    text: `Die Gruppe${group.image ? ' und ihr Bild verschwinden' : ' verschwindet'} sofort aus dem Shop und aus der Verwaltung. Ihre Adresse führt danach ins Leere. Das lässt sich nicht rückgängig machen.`,
  };
}

export interface GroupRow {
  readonly slug: string;
  readonly href: string;
  readonly order: number;
  readonly nameDe: string;
  readonly nameEn: string;
  readonly thumb?: string;
  readonly products: string;
  readonly status: GroupStatus;
  readonly statusLabel: string;
  readonly changed: string;
  readonly hidden: boolean;
}

export function groupRow(group: AdminGroup): GroupRow {
  return {
    slug: group.slug,
    href: groupPath(group.slug),
    order: group.order,
    nameDe: group.name.de,
    nameEn: group.name.en,
    ...(group.image ? { thumb: smallImageUrl(group.slug, group.image) } : {}),
    products: group.productCount === 1 ? '1 Artikel' : `${group.productCount} Artikel`,
    status: group.status,
    statusLabel: groupStatusLabel[group.status],
    changed: formatDateTime(group.updatedAt),
    hidden: group.status === 'hidden',
  };
}

/** Footer of the list: «3 Gruppen · 2 sichtbar · 1 verborgen.» */
export function groupListSummary(groups: ReadonlyArray<Pick<StoredGroup, 'status'>>): string {
  const hidden = groups.filter((g) => g.status === 'hidden').length;
  return `${groups.length === 1 ? '1 Gruppe' : `${groups.length} Gruppen`} · ${groups.length - hidden} sichtbar · ${hidden} verborgen. Die Reihenfolge hier ist die Reihenfolge der Kacheln im Shop.`;
}

export function deletedGroupLine(entry: { slug: string; by: string; at: string }, me: AdminUser): string {
  return `${entry.slug} · gelöscht ${formatDateTime(entry.at)} von ${actorName(entry.by, me)}`;
}

const groupChangedLabel: Readonly<Record<string, string>> = {
  seoTitle: 'SEO-Titel',
  seoDescription: 'Meta-Description',
  image: 'Bild',
};

/** One line of «Änderungsprotokoll» of a group (same form as for products). */
export function groupLogLine(entry: GroupLogEntry, me: AdminUser): LogLine {
  const changed = entry.changed?.map((f) => groupChangedLabel[f.split(/[.[]/)[0]] ?? f);
  return logLine({ ...entry, ...(changed ? { changed } : {}) } as ProductLogEntry, me);
}

/** Checkbox label of a group in the product editor: «Camping», «Archiv (verborgen)». */
export function groupOptionLabel(group: Pick<StoredGroup, 'name' | 'status'>, hiddenSuffix: string): string {
  return group.status === 'hidden' ? `${group.name.de} ${hiddenSuffix}` : group.name.de;
}

export { groupStatuses };
