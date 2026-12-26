// Admin /admin/ (Story 2.3, AD-21): one static page, routing in the browser (/admin/, /admin/orders/<Nr>,
// /admin/kennzahlen). Reads /admin/config.json (from the deploy), logs in with Cognito (PKCE), loads the
// orders from /api/admin/orders and renders the views. 401 → login and back to the requested path;
// 409/422 on a status change → hint and reload (E04-REQ-28). Story 2.4: /admin/artikel and
// /admin/artikel/<slug> (products-views.ts); leaving the editor with unsaved changes asks first. Story 2.5: /admin/artikel/neu.
// Artikelgruppen: /admin/gruppen, /admin/gruppen/<slug>, /admin/gruppen/neu (groups-views.ts).
// Story 6.3: /admin/windsports/ (windsports-views.ts) loads its own report, never the orders.
import { adminText, normalizeTracking, parseRoute, safeReturnPath, statusErrorMessage, type AdminOrder, type CancelChoice, type Route, type StepAction, type Tab } from '../../admin';
import { finishLogin, logout, parseConfig, startLogin, storedToken, storedUser, type AdminConfig } from './auth';
import { listOrders, resendMail, setStatus, Unauthorized, updateFlags } from './api';
import { guardNavigation, leaveProducts, showNewProduct, showProductEditor, showProductList, type ProductsContext } from './products-views';
import { guardGroupNavigation, leaveGroups, showGroupEditor, showGroupList, showNewGroup } from './groups-views';
import { detailView, el, listView, loadingView, loginView, messageView, metricsPage, nav, notice, type NavItem } from './views';
import { showWindsports } from './windsports-views';

interface State {
  config: AdminConfig;
  launchDate: string;
  orders?: AdminOrder[];
  tab: Tab;
  flash?: { kind: 'error' | 'neutral'; text: string };
  /** Path of the view on screen (popstate with unsaved changes returns to it). */
  shownPath: string;
  /** Counts renders, so a late answer of an older view does not replace the current one. */
  seq: number;
}

const root = document.querySelector<HTMLElement>('[data-admin]');
const navSlot = document.querySelector<HTMLElement>('[data-admin-nav]');

function show(view: HTMLElement, route: Route | null): void {
  root!.replaceChildren(view);
  const h1 = view.querySelector('h1');
  if (h1 && route) document.title = `${h1.textContent} – ${adminText.title}`;
}

async function boot(): Promise<void> {
  if (!root) return;
  const launchDate = root.dataset.launchDate ?? '';
  root.replaceChildren(loadingView());
  let config: AdminConfig | undefined;
  try {
    const response = await fetch('/admin/config.json', { cache: 'no-store' });
    config = response.ok ? parseConfig(await response.json()) : undefined;
  } catch {
    config = undefined;
  }
  if (!config) {
    show(messageView(adminText.configMissing, adminText.configMissingText), null);
    return;
  }
  const state: State = { config, launchDate, tab: 'todo', shownPath: currentPath(), seq: 0 };

  const params = new URLSearchParams(location.search);
  if (params.has('code') || params.has('error')) {
    const next = params.has('code') ? await finishLogin(config, params).catch(() => undefined) : undefined;
    if (!next) {
      history.replaceState(null, '', '/admin/');
      showLogin(state, true);
      return;
    }
    history.replaceState(null, '', safeReturnPath(next));
  }

  window.addEventListener('popstate', () => {
    const target = currentPath();
    // Back/forward away from an editor with unsaved changes: stay and ask inline (EXPERIENCE «Verlassen»).
    if (target !== state.shownPath && guarded(target, () => go(state, target))) {
      history.pushState(null, '', state.shownPath);
      return;
    }
    void render(state);
  });
  await render(state);
}

function currentPath(): string {
  return location.pathname + location.search;
}

/** Unsaved changes in the product or group editor: ask first (true = the editor shows the question). */
function guarded(path: string, proceed: () => void): boolean {
  return guardNavigation(path, proceed) || guardGroupNavigation(path, proceed);
}

function showLogin(state: State, failed = false): void {
  leaveProducts();
  leaveGroups();
  state.seq += 1;
  navSlot?.replaceChildren();
  const returnTo = safeReturnPath(currentPath());
  show(loginView(() => void startLogin(state.config, returnTo), failed), null);
}

function navigate(state: State, path: string): void {
  if (guarded(path, () => go(state, path))) return;
  go(state, path);
}

function go(state: State, path: string): void {
  history.pushState(null, '', path);
  state.flash = undefined;
  void render(state);
  window.scrollTo(0, 0);
}

function navItem(route: Route): NavItem | null {
  if (route.view === 'metrics') return 'metrics';
  if (route.view === 'windsports') return 'windsports';
  if (route.view === 'products' || route.view === 'product' || route.view === 'product-new') return 'products';
  if (route.view === 'groups' || route.view === 'group' || route.view === 'group-new') return 'groups';
  if (route.view === 'notfound') return null;
  return 'orders';
}

function productsContext(state: State, token: string, route: Route): ProductsContext {
  const seq = state.seq;
  return {
    token,
    me: storedUser(),
    navigate: (p) => navigate(state, p),
    show: (view) => {
      if (seq === state.seq) show(view, route);
    },
    login: () => showLogin(state),
    replacePath: (path) => {
      history.replaceState(null, '', path);
      state.shownPath = currentPath();
    },
  };
}

async function load(state: State, token: string): Promise<boolean> {
  const result = await listOrders(token);
  if (!result.ok) {
    const reload = el('button', { type: 'button', class: 'btn btn-secondary', onclick: () => void render(state, true) }, adminText.reload);
    show(el('section', {}, el('h1', {}, adminText.listTitle), notice('error', adminText.loadError, undefined, el('br'), reload)), null);
    return false;
  }
  state.orders = result.data.orders;
  return true;
}

async function render(state: State, reload = false): Promise<void> {
  const token = storedToken();
  if (!token) {
    showLogin(state);
    return;
  }
  leaveProducts();
  leaveGroups();
  state.seq += 1;
  state.shownPath = currentPath();
  const route = parseRoute(location.pathname);
  navSlot?.replaceChildren(nav(navItem(route), (p) => navigate(state, p), () => logout(state.config)));
  if (route.view === 'products' || route.view === 'product' || route.view === 'product-new') {
    const ctx = productsContext(state, token.accessToken, route);
    if (route.view === 'products') await showProductList(ctx);
    else if (route.view === 'product-new') showNewProduct(ctx);
    else await showProductEditor(ctx, route.slug);
    return;
  }
  if (route.view === 'groups' || route.view === 'group' || route.view === 'group-new') {
    const ctx = productsContext(state, token.accessToken, route);
    if (route.view === 'groups') await showGroupList(ctx);
    else if (route.view === 'group-new') showNewGroup(ctx);
    else await showGroupEditor(ctx, route.slug);
    return;
  }
  if (route.view === 'windsports') {
    const seq = state.seq;
    await showWindsports({
      token: token.accessToken,
      show: (view) => {
        if (seq === state.seq) show(view, route);
      },
      login: () => {
        if (seq === state.seq) showLogin(state);
      },
      reload: () => void render(state),
    });
    return;
  }
  try {
    if (!state.orders || reload) {
      root!.replaceChildren(loadingView());
      if (!(await load(state, token.accessToken))) return;
    }
    const orders = state.orders!;
    const now = new Date();
    if (route.view === 'list') {
      show(
        listView(orders, state.tab, state.launchDate, now, (p) => navigate(state, p), (tab) => {
          state.tab = tab;
          void render(state);
        }),
        route,
      );
    } else if (route.view === 'metrics') {
      show(metricsPage(orders, state.launchDate, now), route);
    } else if (route.view === 'order') {
      const order = orders.find((o) => o.orderNumber === route.orderNumber);
      if (!order) {
        show(messageView(route.orderNumber, adminText.notFound), route);
        return;
      }
      show(detailView(order, now, detailHandlers(state, order, token.accessToken), state.flash), route);
      state.flash = undefined;
    } else {
      show(messageView(adminText.pageNotFound), route);
    }
  } catch (error) {
    if (error instanceof Unauthorized) {
      showLogin(state);
      return;
    }
    throw error;
  }
}

function replaceOrder(state: State, order: AdminOrder): void {
  state.orders = (state.orders ?? []).map((o) => (o.orderNumber === order.orderNumber ? order : o));
}

function detailHandlers(state: State, order: AdminOrder, token: string) {
  const guard = async (work: () => Promise<void>) => {
    try {
      await work();
    } catch (error) {
      if (error instanceof Unauthorized) showLogin(state);
      else {
        state.flash = { kind: 'error', text: adminText.saveFailed };
        await render(state);
      }
    }
  };
  return {
    navigate: (p: string) => navigate(state, p),
    normalizeTracking,
    copy(text: string, status: HTMLElement) {
      void navigator.clipboard?.writeText(text).then(() => {
        status.textContent = adminText.copied;
        setTimeout(() => (status.textContent = ''), 2000);
      });
    },
    setStatus: (action: StepAction, trackingNumber?: string, cancel?: CancelChoice) =>
      guard(async () => {
        const result = await setStatus(token, order.orderNumber, order.status, action.to, trackingNumber, cancel);
        if (result.ok) {
          replaceOrder(state, result.data.order);
          await render(state);
          return;
        }
        const failure = statusErrorMessage(result.status);
        state.flash = { kind: 'error', text: failure.message };
        await render(state, failure.reload);
      }),
    setFlag: (flag: 'knownPerson' | 'isTest', value: boolean) =>
      guard(async () => {
        const result = await updateFlags(token, order.orderNumber, { [flag]: value });
        if (result.ok) replaceOrder(state, result.data.order);
        else state.flash = { kind: 'error', text: adminText.saveFailed };
        await render(state, !result.ok);
      }),
    resend: () =>
      guard(async () => {
        const result = await resendMail(token, order.orderNumber);
        if (result.ok) {
          replaceOrder(state, { ...order, mailLog: [...order.mailLog, result.data.mailLogEntry] });
          state.flash = result.data.mailLogEntry.ok ? { kind: 'neutral', text: adminText.resent } : { kind: 'error', text: adminText.resendFailed };
        } else {
          state.flash = { kind: 'error', text: adminText.saveFailed };
        }
        await render(state);
      }),
  };
}

void boot();
