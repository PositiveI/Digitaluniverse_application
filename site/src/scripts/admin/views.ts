// DOM of the admin (AD-21): every node comes from el(); text, including customer text, only ever as text
// nodes. No HTML strings anywhere in the admin scripts (site/test/admin.test.ts checks the sources).
import {
  adminText,
  ADMIN_BASE,
  listRow,
  listTiles,
  mailFailedNotice,
  mailRows,
  METRICS_PATH,
  metricsView,
  nextStepPanel,
  orderFacts,
  PRODUCTS_PATH,
  GROUPS_PATH,
  statusLabel,
  tabCounts,
  tabs,
  trackSteps,
  WINDSPORTS_PATH,
  filterOrders,
  failedMail,
  addressText,
  cancelFacts,
  cancelReasonOptions,
  checkCancel,
  type AdminOrder,
  type CancelChoice,
  type StepAction,
  type Tab,
  type Tile,
} from '../../admin';
import { formatDateTime } from '../../../../shared/src/dates.ts';
import { computeMetrics, dueLine } from '../../../../shared/src/metrics.ts';
import { MAX_CANCEL_NOTE_LENGTH, type OrderStatus } from '../../../../shared/src/order-status.ts';

export type Child = Node | string | number | null | undefined | false;
export type Attrs = Record<string, string | boolean | undefined | ((event: Event) => void)>;

/** Creates an element; strings become text nodes, attributes are set one by one, on* values are listeners. */
export function el(tag: string, attrs: Attrs = {}, ...children: Child[]): HTMLElement {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === false) continue;
    if (typeof value === 'function') node.addEventListener(key.replace(/^on/, ''), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.append(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
  }
  return node;
}

/** Navigation inside the admin without reloading the page. */
export type Navigate = (path: string) => void;

export function link(href: string, navigate: Navigate, attrs: Attrs, ...children: Child[]): HTMLElement {
  return el(
    'a',
    {
      href,
      ...attrs,
      onclick: (event: Event) => {
        const e = event as MouseEvent;
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        event.preventDefault();
        navigate(href);
      },
    },
    ...children,
  );
}

export function statusPill(status: OrderStatus): HTMLElement {
  return el('span', { class: `status-pill status-${status}` }, el('span', { class: 'dot', 'aria-hidden': 'true' }), statusLabel[status]);
}

export function tile(t: Tile): HTMLElement {
  return el('div', { class: 'kpi' }, el('span', { class: 'label' }, t.label), el('b', {}, t.value), el('span', { class: 'sub' }, t.sub));
}

export type NavItem = 'orders' | 'products' | 'groups' | 'metrics' | 'windsports';

/** Navigation «Bestellungen · Artikel · Gruppen · Kennzahlen · Windsports · Abmelden» (EXPERIENCE «Verwaltung», Story 6.3, Artikelgruppen). */
export function nav(current: NavItem | null, navigate: Navigate, onLogout: () => void): HTMLElement {
  return el(
    'nav',
    { class: 'adm-nav', 'aria-label': adminText.navLabel },
    link(ADMIN_BASE, navigate, { 'aria-current': current === 'orders' ? 'page' : undefined }, adminText.navOrders),
    link(PRODUCTS_PATH, navigate, { 'aria-current': current === 'products' ? 'page' : undefined }, adminText.navProducts),
    link(GROUPS_PATH, navigate, { 'aria-current': current === 'groups' ? 'page' : undefined }, adminText.navGroups),
    link(METRICS_PATH, navigate, { 'aria-current': current === 'metrics' ? 'page' : undefined }, adminText.navMetrics),
    link(WINDSPORTS_PATH, navigate, { 'aria-current': current === 'windsports' ? 'page' : undefined }, adminText.navWindsports),
    el('button', { type: 'button', class: 'nav-button', onclick: onLogout }, adminText.logout),
  );
}

export function notice(kind: 'error' | 'neutral', title: string, text?: string, ...extra: Child[]): HTMLElement {
  return el(
    'div',
    { class: `notice ${kind}`, role: kind === 'error' ? 'alert' : 'status' },
    el('p', {}, el('strong', {}, title), text ? el('span', { class: 'notice-text' }, text) : null, ...extra),
  );
}

export function loginView(onLogin: () => void, failed: boolean): HTMLElement {
  return el(
    'section',
    { class: 'login' },
    el(
      'div',
      { class: 'card login-card' },
      el('span', { class: 'label' }, adminText.loginLabel),
      el('h1', {}, adminText.loginTitle),
      failed ? notice('error', adminText.loginFailed) : null,
      el('p', { class: 'muted' }, adminText.loginText),
      el('button', { type: 'button', class: 'btn btn-primary', onclick: onLogin }, adminText.loginButton),
      el('p', { class: 'small muted' }, adminText.loginMfa),
      el('p', { class: 'small muted' }, adminText.loginExpired),
    ),
  );
}

export function messageView(title: string, text?: string, ...extra: Child[]): HTMLElement {
  return el('section', { class: 'message' }, el('h1', {}, title), text ? el('p', { class: 'muted' }, text) : null, ...extra);
}

export function loadingView(): HTMLElement {
  return el(
    'section',
    { 'aria-busy': 'true' },
    el('h1', { class: 'visually-hidden' }, adminText.loading),
    el('div', { class: 'skeleton' }),
    el('div', { class: 'skeleton' }),
    el('div', { class: 'skeleton' }),
  );
}

export function listView(orders: readonly AdminOrder[], tab: Tab, launchDate: string, now: Date, navigate: Navigate, onTab: (tab: Tab) => void): HTMLElement {
  const counts = tabCounts(orders);
  const shown = filterOrders(orders, tab);
  const tabNav = el(
    'nav',
    { class: 'tabs', 'aria-label': adminText.filterLabel },
    ...tabs.map((t) =>
      el(
        'button',
        { type: 'button', class: 'tab', 'aria-current': t.id === tab ? 'page' : undefined, onclick: () => onTab(t.id) },
        t.label,
        el('span', { class: 'n' }, counts[t.id]),
      ),
    ),
  );
  const body =
    shown.length === 0
      ? el(
          'div',
          { class: 'empty' },
          el('p', { class: 'empty-title' }, tab === 'todo' ? adminText.emptyTodo : adminText.emptyOther),
          tab === 'todo' ? el('p', { class: 'muted' }, adminText.emptyTodoText) : null,
        )
      : el(
          'table',
          { class: 'orders' },
          el('thead', {}, el('tr', {}, ...adminText.columns.map((c, i) => el('th', { class: i === 3 ? 'hide-m' : i === 4 ? 'r' : undefined }, c)))),
          el(
            'tbody',
            {},
            ...shown.map((order) => {
              const row = listRow(order, now);
              return el(
                'tr',
                {},
                el('td', {}, link(row.href, navigate, { class: 'num' }, row.orderNumber), row.isTest ? el('span', { class: 'test-tag' }, adminText.testOrder) : null),
                el('td', {}, row.date),
                el('td', {}, row.name, el('br'), el('span', { class: 'muted' }, row.address)),
                el('td', { class: 'hide-m' }, ...row.lines.flatMap((l, i) => (i === 0 ? [l] : [el('br'), l]))),
                el('td', { class: 'r' }, row.total),
                el(
                  'td',
                  {},
                  statusPill(row.status),
                  row.due ? el('span', { class: row.due.level === 'error' ? 'due warn' : 'due' }, row.due.text) : null,
                  row.mailFailed ? el('span', { class: 'mailerr' }, adminText.mailFailed) : null,
                ),
              );
            }),
          ),
        );
  return el(
    'section',
    { 'aria-labelledby': 'h-list' },
    el('h1', { id: 'h-list' }, adminText.listTitle),
    el('div', { class: 'kpis' }, ...listTiles(orders, launchDate, now).map(tile)),
    tabNav,
    body,
  );
}

export interface DetailHandlers {
  navigate: Navigate;
  /** cancel: reason and note of the change to cancelled (Storno-Grund). */
  setStatus(action: StepAction, trackingNumber?: string, cancel?: CancelChoice): Promise<void>;
  setFlag(flag: 'knownPerson' | 'isTest', value: boolean): Promise<void>;
  resend(): Promise<void>;
  copy(text: string, status: HTMLElement): void;
  normalizeTracking(value: string): { ok: true; value?: string } | { ok: false; message: string };
}

/** Replaces the children of a node; skips empty entries. */
export function fill(node: HTMLElement, ...children: Child[]): void {
  node.replaceChildren(...children.filter((c): c is Node | string | number => c !== null && c !== undefined && c !== false).map((c) => (typeof c === 'number' ? String(c) : c)));
}

function kv(...pairs: Array<[string, Child[]]>): HTMLElement {
  return el('dl', { class: 'kv' }, ...pairs.flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, ...v)]));
}

function lines(texts: readonly string[]): Child[] {
  return texts.flatMap((t, i) => (i === 0 ? [t] : [el('br'), t]));
}

/**
 * Storno-Grund in the confirmation of «Stornieren …»: the reasons as radios without preselection (the confirm
 * button stays disabled until one is chosen) and the optional note to the buyer with a counter. read() checks
 * like the API and marks the field in error, or returns reason and normalized note.
 */
export function cancelForm(yes: HTMLElement): { node: HTMLElement; read(): CancelChoice | undefined; focus(): void } {
  yes.setAttribute('disabled', '');
  const radios = cancelReasonOptions.map(
    (o) => el('input', { type: 'radio', name: 'cancelReason', id: `cr-${o.value}`, value: o.value, required: true }) as HTMLInputElement,
  );
  const labels = cancelReasonOptions.map((o, i) =>
    el('label', { class: 'radio', for: `cr-${o.value}` }, radios[i], el('span', {}, o.label, el('span', { class: 'muted' }, o.hint))),
  );
  const reasonError = el('span', { class: 'field-error', id: 'cr-error', role: 'alert' });
  const note = el('textarea', {
    id: 'cn',
    name: 'cancelNote',
    rows: '3',
    maxlength: String(MAX_CANCEL_NOTE_LENGTH),
    'aria-describedby': 'cn-error cn-hint cn-count',
  }) as HTMLTextAreaElement;
  const noteError = el('span', { class: 'field-error', id: 'cn-error', role: 'alert' });
  const count = el('span', { class: 'count', id: 'cn-count' }, `0 / ${MAX_CANCEL_NOTE_LENGTH}`);
  radios.forEach((radio) =>
    radio.addEventListener('change', () => {
      radios.forEach((r, i) => labels[i].setAttribute('class', r.checked ? 'radio on' : 'radio'));
      reasonError.textContent = '';
      yes.removeAttribute('disabled');
    }),
  );
  note.addEventListener('input', () => {
    count.textContent = `${note.value.length} / ${MAX_CANCEL_NOTE_LENGTH}`;
    count.setAttribute('class', note.value.length > MAX_CANCEL_NOTE_LENGTH ? 'count over' : 'count');
  });
  const node = el(
    'div',
    { class: 'cancel-form' },
    el(
      'fieldset',
      { 'aria-describedby': 'cr-error' },
      el('legend', {}, adminText.cancelReasonLegend, ' ', el('span', { class: 'muted' }, adminText.cancelReasonRequired)),
      ...labels,
      reasonError,
    ),
    el(
      'div',
      { class: 'field' },
      el('label', { for: 'cn' }, adminText.cancelNoteLabel, ' ', el('span', { class: 'muted' }, adminText.cancelNoteOptional)),
      note,
      el('span', { class: 'hint', id: 'cn-hint' }, adminText.cancelNoteHint),
      count,
      noteError,
    ),
  );
  return {
    node,
    focus: () => radios[0].focus(),
    read() {
      const checked = checkCancel(radios.find((r) => r.checked)?.value, note.value);
      reasonError.textContent = '';
      noteError.textContent = '';
      note.removeAttribute('aria-invalid');
      if (checked.ok) return checked.value;
      if (checked.field === 'reason') {
        reasonError.textContent = checked.message;
        radios[0].focus();
      } else {
        noteError.textContent = checked.message;
        note.setAttribute('aria-invalid', 'true');
        note.focus();
      }
      return undefined;
    },
  };
}

export function detailView(order: AdminOrder, now: Date, h: DetailHandlers, flash?: { kind: 'error' | 'neutral'; text: string }): HTMLElement {
  const facts = orderFacts(order);
  const panel = nextStepPanel(order, now);
  const failed = failedMail(order);
  // E04-REQ-56: the deadline line of the list, also in the detail («Storno fällig» in error).
  const due = dueLine(order, now);

  // Storno-Grund: reason (an old cancellation without one shows «wegen nicht bezahlt») and the note, if any.
  const cancelled = cancelFacts(order);
  const track = cancelled
    ? el(
        'div',
        { class: 'cancelled-info' },
        el('p', { class: 'cancelled-line' }, statusPill('cancelled'), order.timestamps.cancelled ? ` ${formatDateTime(order.timestamps.cancelled)}` : null),
        kv(
          [adminText.cancelReasonFact, [cancelled.reason]],
          ...(cancelled.note.length > 0 ? [[adminText.cancelNoteFact, lines(cancelled.note)] as [string, Child[]]] : []),
        ),
      )
    : el(
          'ol',
          { class: 'track' },
          ...trackSteps(order).map((s) => el('li', { class: s.done ? 'done' : undefined }, el('span', { class: 'dot', 'aria-hidden': 'true' }), s.label, s.time ? el('time', {}, s.time) : null)),
        );

  const copyStatus = el('span', { class: 'copied', role: 'status' });
  const orderCard = el(
    'div',
    { class: 'card' },
    el('h2', {}, adminText.orderBlock),
    kv(
      [adminText.customer, [order.customer.name, ' · ', el('a', { href: facts.mailto }, facts.email)]],
      [
        adminText.deliveryAddress,
        [
          ...lines(facts.address),
          el('br'),
          el('button', { type: 'button', class: 'btn-copy', onclick: () => h.copy(addressText(order), copyStatus) }, adminText.copyAddress),
          copyStatus,
        ],
      ],
      [adminText.lines, lines(facts.lines)],
      // Story 2.6 (E04-REQ-101): subtotal, shipping (amount or «inbegriffen» before 2.6), total incl. shipping.
      [adminText.subtotal, [el('span', { class: 'mono' }, facts.subtotal)]],
      [adminText.shipping, [el('span', { class: facts.shipping === adminText.shippingIncluded ? undefined : 'mono' }, facts.shipping)]],
      [adminText.total, [el('b', { class: 'mono' }, facts.total), ` ${adminText.inclShipping}`]],
      [adminText.twintMessage, [el('span', { class: 'mono' }, facts.twint)]],
      [adminText.language, [facts.language]],
      ...(facts.tracking ? [[adminText.tracking, [el('span', { class: 'mono' }, facts.tracking)]] as [string, Child[]]] : []),
    ),
  );

  const resendButton = el('button', { type: 'button', class: 'btn btn-secondary' }, adminText.resend);
  resendButton.addEventListener('click', () => {
    resendButton.setAttribute('disabled', '');
    void h.resend();
  });
  const rows = mailRows(order);
  const mailCard = el(
    'div',
    { class: 'card' },
    el('h2', {}, adminText.mailLogTitle),
    rows.length === 0
      ? el('p', { class: 'muted' }, adminText.mailLogEmpty)
      : el('ul', { class: 'maillog' }, ...rows.map((r) => el('li', {}, el('span', {}, r.label), el('span', { class: r.ok ? 'ok' : 'bad' }, r.result)))),
    failed
      ? notice('error', mailFailedNotice(failed).title, mailFailedNotice(failed).text, el('br'), resendButton)
      : el('p', { class: 'resend' }, resendButton),
  );

  // Panel «Nächster Schritt»: one main button, inline confirmation, no modal.
  const actionArea = el('div', { class: 'action-area' });
  const trackingInput = panel.tracking
    ? (el('input', { id: 'trk', name: 'trackingNumber', maxlength: '64', autocomplete: 'off', placeholder: adminText.trackingPlaceholder, 'aria-describedby': 'trk-hint' }) as HTMLInputElement)
    : undefined;
  const trackingError = el('span', { class: 'field-error', id: 'trk-error', role: 'alert' });
  const showButtons = () => {
    fill(
      actionArea,
      ...panel.hints.map((t) => el('p', { class: 'small muted' }, t)),
      trackingInput
        ? el(
            'div',
            { class: 'field' },
            el('label', { for: 'trk' }, adminText.trackingLabel, ' ', el('span', { class: 'muted' }, adminText.trackingOptional)),
            trackingInput,
            el('span', { class: 'hint', id: 'trk-hint' }, adminText.trackingHint),
            trackingError,
          )
        : null,
      panel.primary ? el('button', { type: 'button', class: 'btn btn-primary', onclick: () => ask(panel.primary!) }, panel.primary.button) : null,
      panel.cancel ? el('hr') : null,
      panel.cancel && panel.cancelHint ? el('p', { class: 'small muted' }, panel.cancelHint) : null,
      panel.cancel ? el('button', { type: 'button', class: 'btn btn-danger', onclick: () => ask(panel.cancel!) }, panel.cancel.button) : null,
    );
  };
  const ask = (action: StepAction) => {
    let tracking: string | undefined;
    if (trackingInput && action.to === 'shipped') {
      const checked = h.normalizeTracking(trackingInput.value);
      if (!checked.ok) {
        trackingError.textContent = checked.message;
        trackingInput.setAttribute('aria-invalid', 'true');
        trackingInput.focus();
        return;
      }
      trackingError.textContent = '';
      trackingInput.removeAttribute('aria-invalid');
      tracking = checked.value;
    }
    const c = action.confirm(tracking);
    const yes = el('button', { type: 'button', class: action.danger ? 'btn btn-danger' : 'btn btn-primary' }, c.yes);
    const no = el('button', { type: 'button', class: 'btn btn-secondary', onclick: showButtons }, adminText.cancel);
    const reason = action.to === 'cancelled' ? cancelForm(yes) : undefined;
    yes.addEventListener('click', () => {
      let cancel: CancelChoice | undefined;
      if (reason) {
        const checked = reason.read();
        if (!checked) return;
        cancel = checked;
      }
      yes.setAttribute('disabled', '');
      no.setAttribute('disabled', '');
      void h.setStatus(action, tracking, cancel);
    });
    actionArea.replaceChildren(
      el(
        'div',
        { class: 'confirm', role: 'group', 'aria-labelledby': 'confirm-title' },
        el('p', {}, el('b', { id: 'confirm-title' }, c.title), el('br'), el('span', { class: 'small' }, c.text)),
        reason ? reason.node : null,
        el('div', { class: 'buttons' }, yes, no),
      ),
    );
    if (reason) reason.focus();
    else yes.focus();
  };
  showButtons();

  const checkbox = (flag: 'knownPerson' | 'isTest', label: string, hint: string) => {
    const input = el('input', { type: 'checkbox', checked: order[flag] }) as HTMLInputElement;
    input.addEventListener('change', () => {
      input.setAttribute('disabled', '');
      void h.setFlag(flag, input.checked);
    });
    return el('label', { class: 'check' }, input, el('span', {}, label, el('br'), el('span', { class: 'muted' }, hint)));
  };

  const aside = el(
    'aside',
    { class: 'card action', 'aria-labelledby': 'h-next' },
    el('h2', { id: 'h-next' }, adminText.nextStep),
    actionArea,
    el('hr'),
    checkbox('knownPerson', adminText.knownPerson, adminText.knownPersonHint),
    checkbox('isTest', adminText.isTest, adminText.isTestHint),
  );

  return el(
    'section',
    { 'aria-labelledby': 'h-det' },
    el('p', { class: 'back' }, link(ADMIN_BASE, h.navigate, { class: 'small' }, adminText.back)),
    el('div', { class: 'detail-head' }, el('h1', { id: 'h-det', class: 'mono', tabindex: '-1' }, order.orderNumber), statusPill(order.status), order.isTest ? el('span', { class: 'test-tag' }, adminText.testOrder) : null),
    flash ? notice(flash.kind, flash.text) : null,
    el('div', { class: 'detail' }, el('div', { class: 'detail-main' }, el('div', { class: 'card' }, track, due ? el('p', { class: due.level === 'error' ? 'due warn' : 'due', 'data-due': '' }, due.text) : null), orderCard, mailCard), aside),
  );
}

export function metricsPage(orders: readonly AdminOrder[], launchDate: string, now: Date): HTMLElement {
  const view = metricsView(computeMetrics(orders, launchDate, now));
  return el(
    'section',
    { 'aria-labelledby': 'h-kpi' },
    el('h1', { id: 'h-kpi' }, adminText.metricsTitle),
    el('p', { class: 'muted lead' }, adminText.metricsLead),
    el('div', { class: 'kpis kpis-3' }, ...view.tiles.map(tile)),
    el(
      'div',
      { class: 'table-scroll' },
      el(
        'table',
        { class: 'metrics' },
        el('thead', {}, el('tr', {}, ...adminText.metricsColumns.map((c) => el('th', {}, c)))),
        el(
          'tbody',
          {},
          ...view.rows.map((cells, r) =>
            el(
              'tr',
              {},
              ...cells.map((c, i) =>
                el('td', {}, c, i === 5 ? el('span', { class: 'bar', style: `width:${Math.round((view.rates[r] ?? 0) * 60)}px`, 'aria-hidden': 'true' }) : null),
              ),
            ),
          ),
        ),
      ),
    ),
    el('p', { class: 'small muted' }, adminText.metricsNote),
  );
}
