// E04 Story 2.2: cart in localStorage «du-cart» (E04-REQ-08, E04-REQ-50, AD-12): quantities 1..5, broken
// data dropped, blocked storage falls back to page memory, label of the cart link.
import { describe, expect, it } from 'vitest';
import { CART_KEY } from '../src/checkout';
import {
  addOne,
  cartCount,
  cartLinkLabel,
  emptyCart,
  insertItem,
  loadCart,
  memoryStore,
  openStore,
  parseCart,
  quantityOf,
  removeItem,
  saveCart,
  serializeCart,
  setQuantity,
  type Cart,
} from '../src/scripts/cart';

const cart = (...items: Array<[string, number]>): Cart => ({ v: 1, items: items.map(([slug, qty]) => ({ slug, qty })) });

describe('parseCart', () => {
  it('reads a valid cart and keeps the order', () => {
    expect(parseCart('{"v":1,"items":[{"slug":"a","qty":2},{"slug":"b","qty":1}]}')).toEqual(cart(['a', 2], ['b', 1]));
  });

  it.each([null, undefined, '', 'not json', '[]', '{"v":2,"items":[]}', '{"v":1}', '{"v":1,"items":{}}'])(
    'drops broken data %s to an empty cart',
    (text) => {
      expect(parseCart(text)).toEqual(emptyCart());
    },
  );

  it('drops broken lines, keeps each slug once and clamps the quantity to 5', () => {
    const text = JSON.stringify({
      v: 1,
      items: [{ slug: 'a', qty: 9 }, { slug: 'a', qty: 1 }, { slug: '', qty: 1 }, { slug: 'b', qty: 0 }, { slug: 'c', qty: 'x' }, 7, { slug: 'd', qty: 2.7 }],
    });
    expect(parseCart(text)).toEqual(cart(['a', 5], ['d', 2]));
  });

  it('serialises without anything but slug and quantity', () => {
    expect(serializeCart({ v: 1, items: [{ slug: 'a', qty: 2, price: 1 } as never] })).toBe('{"v":1,"items":[{"slug":"a","qty":2}]}');
  });
});

describe('cart operations', () => {
  it('E04-REQ-08/50: one click adds one piece, at most 5', () => {
    let c = emptyCart();
    for (let i = 0; i < 7; i++) c = addOne(c, 'a');
    expect(quantityOf(c, 'a')).toBe(5);
    expect(cartCount(addOne(c, 'b'))).toBe(6);
  });

  it('E04-REQ-09/50: the stepper stays within 1..5', () => {
    const c = cart(['a', 2], ['b', 1]);
    expect(quantityOf(setQuantity(c, 'a', 0), 'a')).toBe(1);
    expect(quantityOf(setQuantity(c, 'a', 6), 'a')).toBe(5);
    expect(quantityOf(setQuantity(c, 'a', 3), 'a')).toBe(3);
  });

  it('removing and undoing puts the line back at its place', () => {
    const c = cart(['a', 2], ['b', 1], ['c', 3]);
    const removed = removeItem(c, 'b');
    expect(removed).toEqual(cart(['a', 2], ['c', 3]));
    expect(insertItem(removed, { slug: 'b', qty: 1 }, 1)).toEqual(c);
    expect(insertItem(c, { slug: 'b', qty: 4 }, 0)).toBe(c);
  });

  it('labels the cart link in both languages', () => {
    expect(cartLinkLabel('de', 0)).toBe('Warenkorb, leer');
    expect(cartLinkLabel('de', 1)).toBe('Warenkorb, 1 Teil');
    expect(cartLinkLabel('de', 3)).toBe('Warenkorb, 3 Teile');
    expect(cartLinkLabel('en', 3)).toMatch(/3/);
  });
});

describe('storage', () => {
  it('saves under du-cart and removes the key for an empty cart', () => {
    const store = memoryStore();
    saveCart(store, cart(['a', 2]));
    expect(store.getItem(CART_KEY)).toBe('{"v":1,"items":[{"slug":"a","qty":2}]}');
    expect(loadCart(store)).toEqual(cart(['a', 2]));
    saveCart(store, emptyCart());
    expect(store.getItem(CART_KEY)).toBeNull();
  });

  it('«Speicher gesperrt»: a throwing storage falls back to page memory', () => {
    const blocked = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('SecurityError');
      },
      removeItem: () => {
        throw new Error('SecurityError');
      },
    } as unknown as Storage;
    const { store, persistent } = openStore(() => blocked);
    expect(persistent).toBe(false);
    saveCart(store, cart(['a', 1]));
    expect(loadCart(store)).toEqual(cart(['a', 1]));
    expect(openStore(() => undefined).persistent).toBe(false);
    expect(loadCart(blocked)).toEqual(emptyCart());
    expect(() => saveCart(blocked, cart(['a', 1]))).not.toThrow();
  });

  it('a working storage is used as is', () => {
    const storage = memoryStore() as unknown as Storage;
    expect(openStore(() => storage)).toEqual({ store: storage, persistent: true });
  });
});
