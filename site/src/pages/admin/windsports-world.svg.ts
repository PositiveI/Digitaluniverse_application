// World map of the admin page /admin/windsports/ (Story 6.3, E06-REQ-44): a static file
// /admin/windsports-world.svg built from Natural Earth 1:50m (world-atlas) in Equal Earth (site/src/admin-world.ts).
// The CloudFront Function passes paths with a dot to S3 unchanged; the page loads it from the own domain.
import type { APIRoute } from 'astro';
import { worldSvg } from '../../admin-world';

export const GET: APIRoute = () => new Response(worldSvg(), { headers: { 'Content-Type': 'image/svg+xml' } });
