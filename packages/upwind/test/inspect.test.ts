import { once } from 'node:events';
import { createServer } from 'node:http';

import type { LocalStack } from '@stayingupwind/local';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { answerOf, edgeAccountOf, refusalOfPath } from '../src/inspect/answer.ts';
import { parseInspectRequest } from '../src/inspect/args.ts';
import { runInspect } from '../src/inspect/command.ts';
import { ownVersion } from '../src/manifest.ts';
import { bundleOf, deployableFunction, projectDir, writeBundle } from './deploy/bundle.ts';
import { projectWith } from './deploy/project.ts';

/**
 * `upwind inspect /path`: what it reads of an answer, what it asks, and what it never does — ask a
 * URL, follow a redirect, or send anything of the person running it.
 */

describe('what an answer says of how it was served', () => {
  it('suggests a check only when the edge gives evidence for it', () => {
    expect(edgeAccountOf('static-page;src=kv').advice).toContain('prerender');
    expect(edgeAccountOf('passthrough;reason=route-not-proved').advice).toContain('upwind build');
    expect(edgeAccountOf('passthrough;reason=sec-fetch-dest').advice).toContain(
      'browser navigation',
    );
    expect(edgeAccountOf('passthrough;reason=sec-fetch-mode').advice).toContain(
      'browser navigation',
    );
  });

  it('omits advice for missing or unfamiliar decisions and reasons', () => {
    expect(edgeAccountOf('passthrough;reason=constructor')).not.toHaveProperty('advice');
    expect(edgeAccountOf('new-kind;reason=sec-fetch-mode')).not.toHaveProperty('advice');
    expect(edgeAccountOf('new-kind')).not.toHaveProperty('advice');
    expect(edgeAccountOf(null)).not.toHaveProperty('advice');
    expect(edgeAccountOf('passthrough;reason=unrecognized')).not.toHaveProperty('advice');
  });

  it('does not combine evidence from conflicting edge headers', () => {
    const headers = new Headers();
    headers.append('X-Arkor-Edge', 'static-page;src=cache');
    headers.append('x-arkor-edge', 'passthrough;reason=sec-fetch-mode');
    const edge = edgeAccountOf(headers.get('x-arkor-edge'));

    expect(edge).toMatchObject({
      decision: 'unknown',
      raw: 'static-page;src=cache, passthrough;reason=sec-fetch-mode',
      reason: undefined,
      source: undefined,
    });
    expect(edge).not.toHaveProperty('advice');
    expect(edgeAccountOf('shell;route=/a,b').decision).toBe('shell');
  });

  it.each([
    'static-page;src=kv,passthrough;reason=static-page-bypass',
    'passthrough;reason=static-page-bypass,static-page;src=kv',
    'static-page,passthrough;reason=sec-fetch-mode',
    'static-page;src=kv;m=6291575e,passthrough;reason=route-not-proved',
  ])('does not diagnose compacted edge accounts in %s', (raw) => {
    const edge = edgeAccountOf(raw);

    expect(edge).toMatchObject({ decision: 'unknown', raw });
    expect(edge).not.toHaveProperty('advice');
  });

  it('preserves commas inside opaque route and manifest values', () => {
    expect(edgeAccountOf('shell;route=/a,b;m=x,y').decision).toBe('shell');
    expect(edgeAccountOf('static-page;src=kv;m=ab%20d,xyz').decision).toBe('static-page');
  });

  it('suggests a comparison without guessing why a static page was bypassed', () => {
    const edge = edgeAccountOf('passthrough;reason=static-page-bypass');

    expect(edge.advice).toContain('without the query');
    expect(edge.advice).toContain('bypass');
  });

  it("reads the edge's decision, reason and source from the edge's own header", () => {
    expect(edgeAccountOf('shell;strategy=s1;src=kv;m=abc;policy=p')).toMatchObject({
      decision: 'shell',
      source: 'kv',
      reason: undefined,
    });
    expect(edgeAccountOf('passthrough;reason=dynamic;fn=app')).toMatchObject({
      decision: 'passthrough',
      reason: 'dynamic',
      source: undefined,
    });
  });

  it('says unknown where the edge says nothing, or names what this version does not', () => {
    expect(edgeAccountOf(null)).toMatchObject({ decision: 'unknown', source: undefined });
    expect(edgeAccountOf('something-new;src=x').meaning).toMatch(/^unknown/u);
    expect(edgeAccountOf('constructor').meaning).toMatch(/^unknown/u);
  });

  it("never takes Next.js's cache HIT for the edge's", () => {
    const answer = answerOf({
      request: 'anonymous GET',
      status: 200,
      headers: new Headers({
        'x-nextjs-cache': 'HIT',
        'x-arkor-edge': 'passthrough;reason=dynamic',
      }),
      headersMs: 1,
      totalMs: 2,
    });

    expect({
      next: answer.nextCache,
      edge: answer.edge.decision,
      src: answer.edge.source,
    }).toStrictEqual({ next: 'HIT', edge: 'passthrough', src: undefined });
    expect(
      answerOf({ request: 'x', status: 200, headers: new Headers(), headersMs: 0, totalMs: 0 })
        .nextCache,
    ).toBe('unknown');
  });

  it('takes a path of the build alone: no URL, no other host', () => {
    expect(refusalOfPath('/blog?page=2')).toBeUndefined();

    // `/\\example.com/` is another host to a URL parser, as `//example.com/` is.
    expect(new URL(String.raw`/\example.com/probe`, 'http://localhost:3000/').host).toBe(
      'example.com',
    );

    for (const asked of [
      'https://example.com/',
      '//example.com/',
      String.raw`/\example.com/probe`,
      String.raw`/blog\..\x`,
      'blog',
      '/with space',
      '',
    ]) {
      expect(refusalOfPath(asked)).toBeDefined();
    }
  });

  it('is asked with a path and, at most, a directory', () => {
    expect(parseInspectRequest(['/blog', 'site', '--json'])).toMatchObject({
      options: { path: '/blog', json: true },
    });
    expect(() => parseInspectRequest([])).toThrow(/takes the path to ask/u);
    expect(() => parseInspectRequest(['/a', 'b', 'c'])).toThrow(/at most one directory/u);
  });
});

/** A project with a build, served by a stack that answers as the test says. */
async function served(): Promise<{
  readonly dir: string;
  readonly asked: {
    readonly url: string;
    readonly headers: Headers;
    readonly redirect: string;
  }[];
  readonly disposed: { count: number };
  readonly fetch: typeof fetch;
  readonly start: () => Promise<LocalStack>;
}> {
  const dir = projectDir();
  projectWith({ dir, adapterVersion: await ownVersion() });
  writeBundle(dir, bundleOf(deployableFunction(dir)));
  const asked: { url: string; headers: Headers; redirect: string }[] = [];
  const disposed = { count: 0 };
  const stack = {
    url: new URL('http://127.0.0.1:4321/'),
    deploymentId: 'dpl_inspected',
    dispose: () => {
      disposed.count += 1;
      return Promise.resolve();
    },
  } as unknown as LocalStack;
  const fetch: typeof globalThis.fetch = (input, init) => {
    const request = new Request(input, init);
    asked.push({ url: request.url, headers: request.headers, redirect: init?.redirect ?? '' });
    return Promise.resolve(
      new Response('moved', {
        status: 307,
        headers: {
          location: 'https://elsewhere.example/sign-in',
          'x-nextjs-cache': 'HIT',
          'x-arkor-edge': 'passthrough;reason=middleware',
        },
      }),
    );
  };
  return { dir, asked, disposed, fetch, start: () => Promise.resolve(stack) };
}

/** A redirect whose location would set the terminal's clipboard (OSC 52) if printed as it is. */
const clipboardRedirect: typeof globalThis.fetch = () => {
  return Promise.resolve(
    new Response(null, {
      status: 307,
      headers: { location: 'https://elsewhere.example/\u{1B}]52;c;aGk=\u{7}' },
    }),
  );
};

describe('an inspection', () => {
  let printed: string[];
  let errors: string[];

  beforeEach(() => {
    printed = [];
    errors = [];
    vi.spyOn(console, 'log').mockImplementation((text: string) => {
      printed.push(text);
    });
    vi.spyOn(console, 'error').mockImplementation((text: string) => {
      errors.push(text);
    });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('asks the path twice of the build here, follows no redirect, and sends nothing of the user’s', async () => {
    vi.stubEnv('COOKIE', 'session=secret');
    const { dir, asked, disposed, fetch, start } = await served();

    await expect(
      runInspect(
        { path: '/account', projectDir: dir, envFiles: [], json: false },
        { fetch, start },
      ),
    ).resolves.toBe(0);

    expect(asked.map(({ url, redirect }) => ({ url, redirect }))).toStrictEqual([
      { url: 'http://127.0.0.1:4321/account', redirect: 'manual' },
      { url: 'http://127.0.0.1:4321/account', redirect: 'manual' },
    ]);

    for (const { headers } of asked) {
      expect([headers.get('cookie'), headers.get('authorization')]).toStrictEqual([null, null]);
    }

    expect(asked[1]?.headers.get('sec-fetch-mode')).toBe('navigate');
    expect(asked[0]?.headers.get('sec-fetch-mode')).toBeNull();

    const said = printed.join('\n');

    expect(
      [
        /anonymous GET: 307/u,
        /browser navigation GET: 307/u,
        /Next\.js cache \(x-nextjs-cache\): HIT/u,
        /Upwind edge: passthrough — handed the request to the Function/u,
        /edge cache source: unknown/u,
        /location: https:\/\/elsewhere\.example\/sign-in \(not followed\)/u,
      ].filter((pattern) => !pattern.test(said)),
    ).toStrictEqual([]);
    expect(disposed.count).toBe(1);
  });

  it('sends the navigation metadata all the way to the server', async () => {
    const { dir, start } = await served();
    const probes: (string | undefined)[][] = [];
    const server = createServer((request, response) => {
      probes.push([
        request.headers['sec-fetch-mode'],
        request.headers['sec-fetch-dest'],
        request.headers['accept-encoding'],
      ]);
      response.setHeader('Cache-Control', ['private', 'no-store']);
      response.end();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        throw new Error('expected a TCP address');
      }
      const stack = await start();
      stack.url.port = String(address.port);
      const code = await runInspect(
        { path: '/', projectDir: dir, envFiles: [], json: false },
        { start },
      );

      expect(code).toBe(0);
      expect(probes).toStrictEqual([
        [undefined, undefined, 'gzip, deflate'],
        ['navigate', 'document', 'gzip, deflate'],
      ]);
      expect(printed.join('\n')).toContain('cache-control: private, no-store');
    } finally {
      server.close();
    }
  });

  it('reads each answer to its last byte without holding it whole', async () => {
    const { dir, start } = await served();
    const chunks = 16;
    let pulled = 0;
    const fetch: typeof globalThis.fetch = () => {
      const body = new ReadableStream<Uint8Array>({
        pull: (controller) => {
          pulled += 1;
          if (pulled > chunks * 2) {
            controller.close();
            return;
          }
          controller.enqueue(new Uint8Array(1024 * 1024));
        },
      });
      const response = new Response(body, { status: 200 });
      // Held whole, the answer would come back through arrayBuffer(): it is never asked for.
      Object.defineProperty(response, 'arrayBuffer', {
        value: () => Promise.reject(new Error('read whole')),
      });
      return Promise.resolve(response);
    };

    await expect(
      runInspect(
        { path: '/video.mp4', projectDir: dir, envFiles: [], json: false },
        { fetch, start },
      ),
    ).resolves.toBe(0);
    expect(pulled).toBeGreaterThan(chunks * 2);
    expect(errors.join('\n')).not.toContain('read whole');
  });

  it('prints what an answer says with its control characters escaped', async () => {
    const { dir, start } = await served();

    await expect(
      runInspect(
        { path: '/', projectDir: dir, envFiles: [], json: false },
        { fetch: clipboardRedirect, start },
      ),
    ).resolves.toBe(0);
    expect(printed.join('\n')).toContain(String.raw`elsewhere.example/\u001b]52;c;aGk=\u0007`);
    expect(printed.join('\n')).not.toContain('\u{1B}');
    expect(printed.join('\n')).not.toContain('\u{7}');
  });

  it('refuses a URL before it starts anything', async () => {
    const { dir, asked, fetch, start } = await served();
    const starting = vi.fn(start);

    await expect(
      runInspect(
        { path: 'https://example.com/', projectDir: dir, envFiles: [], json: false },
        { fetch, start: starting },
      ),
    ).resolves.toBe(1);
    expect(starting).not.toHaveBeenCalled();
    expect(asked).toStrictEqual([]);
    expect(errors.join('\n')).toMatch(/asks a path of the build served here/u);
  });
});
