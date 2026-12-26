// Calls of the group API (Artikelgruppen, /api/admin/groups*) with the access token as Bearer, same origin. Writes
// carry If-Match "<version>"; a stale version answers 409 version_conflict, a missing one 428.
import type { StoredGroup } from '../../../../shared/src/groups.ts';
import type { UploadType } from '../../../../shared/src/products.ts';
import type { GroupBody, GroupList, GroupLogEntry } from '../../admin-groups';
import type { PublishInfo } from '../../admin';
import { request } from './api';
import { ifMatch, SAVE_TIMEOUT_MS, type UploadGrant } from './products-api';

const groupUrl = (slug: string) => `/api/admin/groups/${encodeURIComponent(slug)}`;

export function listGroups(token: string) {
  return request<GroupList>(token, 'GET', '/api/admin/groups');
}

export function getGroup(token: string, slug: string) {
  return request<{ group: StoredGroup }>(token, 'GET', groupUrl(slug));
}

export function createGroup(token: string, body: GroupBody) {
  return request<{ group: StoredGroup; publish: PublishInfo }>(token, 'POST', '/api/admin/groups', { body, timeoutMs: SAVE_TIMEOUT_MS });
}

export function updateGroup(token: string, slug: string, version: number, body: GroupBody) {
  return request<{ group: StoredGroup; publish: PublishInfo }>(token, 'PUT', groupUrl(slug), {
    body,
    headers: { 'if-match': ifMatch(version) },
    timeoutMs: SAVE_TIMEOUT_MS,
  });
}

/** 400 group_not_empty while products name the group (error.products: [{slug, name}]). */
export function deleteGroup(token: string, slug: string, version: number) {
  return request<{ publish: PublishInfo }>(token, 'DELETE', groupUrl(slug), { headers: { 'if-match': ifMatch(version) }, timeoutMs: SAVE_TIMEOUT_MS });
}

export function groupHistory(token: string, slug: string) {
  return request<{ entries: GroupLogEntry[] }>(token, 'GET', `${groupUrl(slug)}/history`);
}

/** The two upload targets (variants l and s) of a new group image; `bytes` = size of the original file. */
export function requestGroupImageUpload(token: string, slug: string, body: { contentType: UploadType; bytes: number }) {
  return request<UploadGrant>(token, 'POST', `${groupUrl(slug)}/image`, { body, timeoutMs: SAVE_TIMEOUT_MS });
}
