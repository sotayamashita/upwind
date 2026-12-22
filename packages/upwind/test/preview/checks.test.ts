import { EDGE_DEBUG_HEADER } from '@stayingupwind/core/request';
import { describe, expect, it } from 'vitest';

import { describeResult } from '../../src/deploy/path-checks.ts';
import { checkedPaths, failedChecks } from '../../src/preview/checks.ts';

const SITE = new URL('http://localhost:3000/');

/** A site answering each path as the map says, and failing a path it does not name. */
function site(answers: ReadonlyMap<string, () => Response>): typeof fetch {
  return (input) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input));
    const answer = answers.get(pathname);
    return answer === undefined
      ? Promise.reject(new Error('connection refused'))
      : Promise.resolve(answer());
  };
}

describe('the paths a deploy asks, asked of a preview', () => {
  it.each([
    ['Application/RSS+XML; charset=utf-8', true],
    ['application/rss+xml; profile="a,b"', true],
    ['application/rss+xml; title="a\\",b"', true],
    ['application/rss+xml; profile="a,b", text/html', false],
    ['application/rss+xml; profile="a, text/html', false],
    ['application/rss+xml\u{A0}', false],
    ['text/html', false],
    ['application/rss+xml, text/html', false],
    ['application/rss+xml; charset=utf-8, text/html', false],
    [null, false],
  ] as const)('checks the media type of a 200 response (%s)', async (type, ok) => {
    const fetchImpl = site(
      new Map([
        [
          '/feed.rss',
          () => new Response(null, { headers: type === null ? {} : { 'content-type': type } }),
        ],
      ]),
    );
    const check = { path: '/feed.rss', expect: [200], contentType: 'application/rss+xml' };

    await expect(checkedPaths(SITE, [check], { fetchImpl })).resolves.toMatchObject([
      { ok, status: 200, expectedContentType: check.contentType },
    ]);
  });

  it.each([
    ['<main>Order</main>', true],
    ['private-body', false],
    [`${'x'.repeat(65_531)}Order`, true],
    [`${'x'.repeat(65_532)}Order`, false],
  ] as const)('checks only the first 64 KiB of a body (case %#)', async (body, ok) => {
    const fetchImpl = site(new Map([['/', () => new Response(body)]]));
    const [result] = await checkedPaths(
      SITE,
      [{ path: '/', expect: [200], bodyIncludes: 'Order' }],
      { fetchImpl },
    );

    expect(result?.ok).toBe(ok);
    expect(JSON.stringify(result)).not.toMatch(/private-body|Order/u);
  });

  it('says why a body check failed where the status is the one expected', async () => {
    const fetchImpl = site(new Map([['/checkout', () => new Response('Sign in')]]));
    const results = await checkedPaths(
      SITE,
      [{ path: '/checkout', expect: [200], bodyIncludes: 'Your basket' }],
      { fetchImpl },
    );

    expect(results.map((result) => describeResult(result))).toStrictEqual([
      '/checkout did not include the required text',
    ]);
  });

  it('matches UTF-8 across chunks and cancels after a match', async () => {
    let cancelled = false;
    const bytes = new TextEncoder().encode('お会計');
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 2));
        controller.enqueue(bytes.slice(2));
      },
      cancel() {
        cancelled = true;
      },
    });
    const fetchImpl = site(new Map([['/', () => new Response(body)]]));

    await expect(
      failedChecks(SITE, [{ path: '/', expect: [200], bodyIncludes: 'お会計' }], { fetchImpl }),
    ).resolves.toStrictEqual([]);
    expect(cancelled).toBe(true);
  });

  it.each([
    ['/orders?token=private#x', true],
    ['../orders', true],
    ['http://localhost:3000/orders', true],
    ['https://other.test/orders', false],
    ['/wrong?token=private', false],
    [null, false],
  ] as const)('checks the resolved redirect without following it (%s)', async (location, ok) => {
    const fetchImpl = site(
      new Map([
        [
          '/shop/start',
          () => new Response(null, { status: 302, headers: location === null ? {} : { location } }),
        ],
      ]),
    );
    const [result] = await checkedPaths(
      SITE,
      [{ path: '/shop/start', expect: [302], redirectTo: '/orders' }],
      { fetchImpl },
    );

    expect(result?.ok).toBe(ok);
    expect(JSON.stringify(result)).not.toContain('private');
  });

  it('keeps the redirect mismatch when cancelling the unused body fails', async () => {
    const body = new ReadableStream<Uint8Array>({
      cancel() {
        throw new Error('private detail');
      },
    });
    const fetchImpl = site(
      new Map([
        ['/old', () => new Response(body, { status: 302, headers: { location: '/wrong' } })],
      ]),
    );

    await expect(
      failedChecks(SITE, [{ path: '/old', expect: [302], redirectTo: '/login' }], { fetchImpl }),
    ).resolves.toStrictEqual(['/old did not redirect to the required path']);
  });

  it('matches a redirect path the URL parser writes otherwise', async () => {
    const fetchImpl = site(
      new Map([
        ['/old', () => new Response(null, { status: 308, headers: { location: '/docs/{id}' } })],
      ]),
    );

    await expect(
      failedChecks(SITE, [{ path: '/old', expect: [308], redirectTo: '/docs/{id}' }], {
        fetchImpl,
      }),
    ).resolves.toStrictEqual([]);
  });

  it('pass where each is answered short of a server error', async () => {
    const fetchImpl = site(
      new Map([
        ['/', () => new Response('home')],
        ['/gone', () => new Response('missing', { status: 404 })],
        ['/moved', () => new Response(null, { status: 308, headers: { location: '/' } })],
      ]),
    );

    await expect(
      failedChecks(SITE, ['/', '/gone', '/moved'], { fetchImpl }),
    ).resolves.toStrictEqual([]);
  });

  it('stop being asked once stopped, failing none for it', async () => {
    const stop = new AbortController();
    const asked: string[] = [];
    // The stop arrives while the first path is asked, which it aborts.
    const fetchImpl: typeof fetch = (input, init) => {
      asked.push(new URL(input instanceof Request ? input.url : String(input)).pathname);
      const { promise, reject } = Promise.withResolvers<Response>();
      init?.signal?.addEventListener('abort', () => {
        reject(new Error('aborted'));
      });
      stop.abort();
      return promise;
    };

    await expect(
      failedChecks(SITE, ['/held', '/after'], { fetchImpl, signal: stop.signal }),
    ).resolves.toStrictEqual([]);
    expect(asked).toStrictEqual(['/held']);
  });

  it('fail on a server error, on no deployment, and where nothing answers', async () => {
    const fetchImpl = site(
      new Map([
        ['/broken', () => new Response('error', { status: 502 })],
        [
          '/empty',
          () => {
            return new Response('none', {
              headers: { [EDGE_DEBUG_HEADER]: 'mode=edge; reason=no-pointer' },
            });
          },
        ],
      ]),
    );

    await expect(
      failedChecks(SITE, ['/broken', '/empty', '/unreached'], { fetchImpl }),
    ).resolves.toStrictEqual([
      '/broken was answered with 502',
      '/empty was answered with no deployment',
      '/unreached was not answered: connection refused',
    ]);
  });

  it('hold a path written with `expect` to its statuses, as a deploy would', async () => {
    const fetchImpl = site(
      new Map([
        ['/account', () => new Response('', { status: 307, headers: { location: '/sign-in' } })],
        ['/api/private', () => new Response('', { status: 401 })],
        ['/checkout', () => new Response('missing', { status: 404 })],
      ]),
    );

    await expect(
      checkedPaths(
        SITE,
        [
          '/checkout',
          { path: '/checkout', expect: [200] },
          { path: '/account', expect: [307] },
          { path: '/api/private', expect: [401] },
        ],
        { fetchImpl },
      ),
    ).resolves.toStrictEqual([
      { path: '/checkout', expect: undefined, status: 404, ok: true, reason: undefined },
      {
        path: '/checkout',
        expect: [200],
        status: 404,
        ok: false,
        reason: '/checkout was answered with 404, and deploy.checks expects 200',
      },
      { path: '/account', expect: [307], status: 307, ok: true, reason: undefined },
      { path: '/api/private', expect: [401], status: 401, ok: true, reason: undefined },
    ]);
  });
});
