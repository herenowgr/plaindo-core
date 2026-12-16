// SPDX-License-Identifier: BSD-3-Clause
import { createObject, davRequest, deleteObject, updateObject } from 'tsdav';
import { CalDavError, parseCalDavMultistatus } from './discovery.ts';
import type { CalendarTransport } from './discovery.ts';
import { isStrongEtag } from './etag.ts';
import type { EventTransport } from './events.ts';

const dav = 'DAV:';

export type DavClientOptions = {
  fetch: typeof globalThis.fetch;
  headers?: HeadersInit;
  signal?: AbortSignal;
  /** Called for additional HTTPS origins before sending any request headers. */
  allowOrigin?: (target: URL, endpoint: URL) => boolean;
};

export type DavEntry = {
  url: string;
  collection: boolean;
  etag?: string;
};

export class DavHttpError extends Error {
  constructor(readonly status: number) {
    super(`The WebDAV server returned HTTP ${status}.`);
  }
}

/**
 * Adapts the host's Fetch implementation to DAV operations. The host must honor manual redirects.
 * The existing CalDAV callers retain discovery, partial response and write-verification policies.
 */
export function createDavClient(endpoint: string, options: DavClientOptions) {
  function parseAddress(address: string) {
    const url = new URL(address);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new TypeError('Invalid DAV address.');
    }
    return url;
  }
  const base = parseAddress(endpoint);
  const headers = new Headers(options.headers);
  const request: typeof globalThis.fetch = (input, init) => {
    const target = parseAddress(String(input));
    if (target.origin !== base.origin &&
      !(target.protocol === 'https:' && base.protocol === 'https:' && options.allowOrigin?.(target, new URL(base)))) {
      throw new TypeError('DAV requests may only use an allowed origin.');
    }
    const outgoing = new Headers(headers);
    new Headers(init?.headers).forEach((value, name) => outgoing.set(name, value));
    return options.fetch(target.href, { ...init, headers: outgoing, redirect: 'manual', signal: options.signal });
  };

  async function xml(url: string, method: 'PROPFIND' | 'REPORT', depth: '0' | '1' | undefined, body: string | Record<string, unknown>) {
    let response: Response | undefined;
    const [result] = await davRequest({
      url,
      init: { method, headers: depth ? { Depth: depth } : undefined, body, namespace: 'd' },
      convertIncoming: typeof body !== 'string',
      parseOutgoing: false,
      fetch: async (input, init) => {
        response = await request(input, init);
        return response;
      },
    });
    return { status: result.status, text: result.raw as string, location: response?.headers.get('Location') ?? undefined };
  }

  function create(url: string, body: BodyInit, contentType: string) {
    return createObject({
      url, data: body, headers: { 'Content-Type': contentType, 'If-None-Match': '*' }, fetch: request,
    });
  }

  function update(url: string, body: BodyInit, contentType: string, etag: string) {
    if (!isStrongEtag(etag)) throw new TypeError('A strong ETag is required to update a DAV resource.');
    return updateObject({ url, data: body, etag, headers: { 'Content-Type': contentType }, fetch: request });
  }

  function remove(url: string, etag: string) {
    if (!isStrongEtag(etag)) throw new TypeError('A strong ETag is required to delete a DAV resource.');
    return deleteObject({ url, etag, fetch: request });
  }

  const calendarTransport: CalendarTransport = ({ url, depth, body }) => xml(url, 'PROPFIND', depth === 0 ? '0' : '1', body);
  const eventTransport: EventTransport = async (event) => {
    if (event.method === 'PROPFIND') return xml(event.url, 'PROPFIND', '0', event.body);
    if (event.method === 'REPORT') return xml(event.url, 'REPORT', event.reportDepth === 'omit' ? undefined : event.reportDepth ?? '1', event.body);
    if (event.method === 'GET') {
      const response = await request(event.url, { method: 'GET' });
      return { status: response.status, text: await response.text(), etag: response.headers.get('ETag') ?? undefined };
    }
    const contentType = 'text/calendar; charset=utf-8';
    const response = !('body' in event) ? await remove(event.url, event.etag ?? '')
      : event.create ? await create(event.url, event.body, contentType)
      : await update(event.url, event.body, contentType, event.etag ?? '');
    await response.body?.cancel();
    return { status: response.status, etag: response.headers.get('ETag') ?? undefined };
  };

  async function entries(address: string, depth: '0' | '1'): Promise<DavEntry[]> {
    const url = parseAddress(address);
    const response = await xml(url.href, 'PROPFIND', depth, {
      propfind: {
        _attributes: { 'xmlns:d': dav },
        prop: { resourcetype: {}, getetag: {} },
      },
    });
    if (response.status !== 207) throw new DavHttpError(response.status);
    const path = url.pathname.replace(/\/$/u, '');
    const found = new Map<string, DavEntry>();
    let root: DavEntry | undefined;
    try {
      for (const resource of parseCalDavMultistatus(response.text, url.href, true)) {
        const member = new URL(resource.url);
        const memberPath = member.pathname.replace(/\/$/u, '');
        const isRoot = memberPath === path;
        const isChild = depth === '1' && memberPath.startsWith(path + '/') &&
          /^[^/]+$/u.test(memberPath.slice(path.length + 1));
        if (member.origin !== url.origin || (!isRoot && !isChild)) throw new Error();
        if (resource.status !== undefined && resource.status !== 200) throw new DavHttpError(resource.status);
        const type = resource.property(dav, 'resourcetype');
        if (!type || found.has(memberPath)) throw new Error();
        const entry = {
          url: resource.url,
          collection: type.children.some((node) => node.namespaceURI === dav && node.localName === 'collection'),
          etag: resource.property(dav, 'getetag')?.textContent.trim() || undefined,
        };
        found.set(memberPath, entry);
        if (isRoot) root = entry;
      }
    } catch (error) {
      if (error instanceof DavHttpError) throw error;
      throw new Error('The server returned an invalid WebDAV listing.', { cause: error });
    }
    if (!root || (depth === '1' && !root.collection)) throw new Error('The server returned an invalid WebDAV listing.');
    return depth === '0' ? [root] : [...found.values()].filter((entry) => entry !== root);
  }

  return {
    calendarTransport, eventTransport,
    async stat(url: string) { const [entry] = await entries(url, '0'); return entry; },
    list: (url: string) => entries(url, '1'),
    get: (url: string) => request(url, { method: 'GET' }),
    head: (url: string) => request(url, { method: 'HEAD' }),
    makeCollection: (url: string) => request(url, { method: 'MKCOL' }),
    create, update, remove,
  };
}
