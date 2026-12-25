/// <reference types="astro/client" />

// Plain tsc (npm run typecheck) does not know .astro files; the Astro compiler does.
// Tests import components for the Container API, so give them a type here.
declare module '*.astro' {
  import type { AstroComponentFactory } from 'astro/runtime/server/index.js';
  const component: AstroComponentFactory;
  export default component;
}
