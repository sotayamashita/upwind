import { EDGE_DEBUG_HEADER } from '@stayingupwind/core/request';
import { releaseStream } from '@stayingupwind/core/util';

/**
 * The paths a deployment is asked before it is made the live one (`deploy.checks`), and how each
 * answer is judged — one judgement for `upwind preview`, `upwind deploy` and `upwind rollback`, so
 * that a path a preview passes is one a deploy passes.
 *
 * A path fails where nothing answers it, where the edge says it had no deployment to serve it, or
 * where it is answered with a server error. A path written as `{ path, expect }` fails as well where
 * its status is not one of those it expects — a redirect it means to send, a 401 a signed-out
 * visitor is meant to get, a 200 a page is meant to answer with rather than a 404. The first three
 * hold whatever a check expects: `expect` names statuses below 500 alone (the adapter's schema), and
 * an answer with no deployment behind it fails even where its status is one expected. A check that
 * names a `contentType` fails as well where the answer is not of that one media type, one that names
 * `bodyIncludes` where the start of the body lacks that text, and one that names `redirectTo` where
 * the answer does not redirect to that path of the same site.
 *
 * Each is asked once, without following a redirect, with nothing of the person running it — no
 * cookie, no credential — and only of the site the deployment is reached at.
 */

/**
 * A check as the project's configuration writes it: a path, or a path with the statuses, media type,
 * body text and redirect path it expects.
 */
export type DeployCheck =
  | string
  | {
      readonly path: string;
      readonly expect?: readonly number[] | undefined;
      readonly contentType?: string | undefined;
      readonly bodyIncludes?: string | undefined;
      readonly redirectTo?: string | undefined;
    };

/** How one path was answered, and how that was judged. */
export interface CheckResult {
  readonly path: string;
  /** The statuses `deploy.checks` expects of it; none where it expects any below 500. */
  readonly expect: readonly number[] | undefined;
  /** The status it was answered with; none where it was not answered. */
  readonly status: number | undefined;
  /** The media type `deploy.checks` expects of it, in lower case; absent where it names none. */
  readonly expectedContentType?: string;
  /** The media type it was answered with, where one is expected; `null` where it named no single one. */
  readonly contentType?: string | null;
  readonly ok: boolean;
  /** Why it failed, as a sentence that names the path; none where it passed. */
  readonly reason: string | undefined;
}

const REQUEST_TIMEOUT_MS = 15_000;
const SERVER_ERROR = 500;
/** What the edge says of a request it had no deployment to serve (`handleStandalone`). */
const NO_DEPLOYMENT = new Set(['reason=no-pointer', 'reason=pointer-unavailable']);

export function pathOf(check: DeployCheck): string {
  return typeof check === 'string' ? check : check.path;
}

export function expectOf(check: DeployCheck): readonly number[] | undefined {
  return typeof check === 'string' ? undefined : check.expect;
}

/** The media type a check expects, in lower case. */
function contentTypeOf(check: DeployCheck): string | undefined {
  return typeof check === 'string' ? undefined : check.contentType?.toLowerCase();
}

/** The one media type an answer names, in lower case; none where it names none, or several. */
function mediaTypeOf(headers: Headers | undefined): string | null {
  const raw = headers?.get('content-type') ?? '';
  // A comma can belong to a quoted parameter, including after an escaped quote.
  const type = /^([\w!#$&^.+-]+\/[\w!#$&^.+-]+)[\t ]*(?:;|$)/u.exec(raw);
  if (!type || !/^(?:[^",]|"(?:[^"\\]|\\.)*")*$/u.test(raw.slice(type[0].length))) return null;
  return type[1]?.toLowerCase() ?? null;
}

/** The statuses, as a sentence lists them: `200`, `301 or 308`, `200, 304 or 404`. */
function statusList(statuses: readonly number[]): string {
  const said = statuses.map(String);
  const last = said.pop();
  return said.length === 0 ? (last ?? '') : `${said.join(', ')} or ${last ?? ''}`;
}

/** What a check expects, in words: `200`, or any status below 500. */
export function expectation(check: Pick<CheckResult, 'expect'>): string {
  return check.expect === undefined ? 'below 500' : statusList(check.expect);
}

/** How a path is asked: where, with which headers, through what, and until when. */
export interface AskOptions {
  readonly origin: URL;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly fetch?: typeof fetch | undefined;
  /** Stops the asking: a path asked when it aborts is neither passed nor failed. */
  readonly signal?: AbortSignal | undefined;
}

function result(
  check: DeployCheck,
  status: number | undefined,
  reason: string | undefined,
  headers?: Headers,
): CheckResult {
  const expectedContentType = contentTypeOf(check);
  return {
    path: pathOf(check),
    expect: expectOf(check),
    status,
    ok: reason === undefined,
    reason,
    ...(expectedContentType !== undefined && {
      expectedContentType,
      contentType: mediaTypeOf(headers),
    }),
  };
}

const MAX_BODY_BYTES = 65_536;

async function checkBody(
  response: Response,
  marker: string,
  path: string,
): Promise<string | undefined> {
  const reader = response.body?.getReader();
  const missing = `${path} did not include the required text`;
  if (!reader) return missing;
  const bytes = Buffer.alloc(MAX_BODY_BYTES);
  const target = Buffer.from(marker);
  let length = 0;
  try {
    while (length < MAX_BODY_BYTES) {
      const chunk = await reader.read();
      if (chunk.done) return missing;
      const part = chunk.value.subarray(0, MAX_BODY_BYTES - length);
      const offset = Math.max(0, length - target.length + 1);
      bytes.set(part, length);
      length += part.length;
      if (bytes.subarray(0, length).includes(target, offset)) return undefined;
    }
    return `${missing} in the first 64 KiB`;
  } catch {
    return `${path} could not read the response body`;
  } finally {
    releaseStream(reader);
  }
}

function redirectMatches(request: URL, response: Response, path: string): boolean {
  const location = response.headers.get('location');
  if (location === null || location === '') return false;
  const target = URL.parse(location, request);
  return (
    target !== null &&
    target.origin === request.origin &&
    !target.username &&
    !target.password &&
    // Both sides as the URL parser writes a path: `/a/../b` is `/b`, and `{` is `%7B`.
    target.pathname === new URL(path, request).pathname
  );
}

/** Why an answer fails the check; nothing where it passes. */
function judged(check: DeployCheck, response: Response, request: URL): string | undefined {
  const path = pathOf(check);
  const said = (response.headers.get(EDGE_DEBUG_HEADER) ?? '').split(';');
  if (said.some((part) => NO_DEPLOYMENT.has(part.trim()))) {
    return `${path} was answered with no deployment`;
  }
  const { status } = response;
  if (status >= SERVER_ERROR) {
    return `${path} was answered with ${String(status)}`;
  }
  const expected = expectOf(check);
  if (expected !== undefined && !expected.includes(status)) {
    return `${path} was answered with ${String(status)}, and deploy.checks expects ${statusList(expected)}`;
  }
  const expectedContentType = contentTypeOf(check);
  const contentType = mediaTypeOf(response.headers);
  if (expectedContentType !== undefined && contentType !== expectedContentType) {
    return `${path} returned ${contentType ?? 'no single Content-Type'}, expected ${expectedContentType}`;
  }
  if (
    typeof check !== 'string' &&
    check.redirectTo !== undefined &&
    !redirectMatches(request, response, check.redirectTo)
  ) {
    return `${path} did not redirect to the required path`;
  }
  return undefined;
}

/**
 * Ask one path and judge its answer; nothing where the asking was stopped before it was answered,
 * which neither passes nor fails it.
 */
export async function askPath(
  check: DeployCheck,
  options: AskOptions,
): Promise<CheckResult | undefined> {
  const send = options.fetch ?? fetch;
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const { signal: stop } = options;
  try {
    const request = new URL(pathOf(check), options.origin);
    const response = await send(request, {
      headers: options.headers ?? {},
      redirect: 'manual',
      signal: stop === undefined ? timeout : AbortSignal.any([timeout, stop]),
    });
    let reason = judged(check, response, request);
    if (reason === undefined && typeof check !== 'string' && check.bodyIncludes !== undefined) {
      reason = await checkBody(response, check.bodyIncludes, check.path);
    } else {
      releaseStream(response.body);
    }
    if (stop?.aborted === true) return undefined;
    return result(check, response.status, reason, response.headers);
  } catch (error) {
    if (stop?.aborted === true) {
      return undefined;
    }
    const detail = error instanceof Error ? error.message : String(error);
    return result(check, undefined, `${pathOf(check)} was not answered: ${detail}`);
  }
}

/** Ask every path in turn, as given; those the asking was stopped before are left out. */
export async function askPaths(
  checks: readonly DeployCheck[],
  options: AskOptions,
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const check of checks) {
    if (options.signal?.aborted === true) {
      break;
    }
    const asked = await askPath(check, options);
    if (asked !== undefined) {
      results.push(asked);
    }
  }
  return results;
}

/** One line for a result: why it failed, or `/checkout 200, expected 200 — passed`. */
export function describeResult(checked: CheckResult): string {
  if (checked.reason !== undefined) {
    return checked.reason;
  }
  const answered = `${checked.path} ${String(checked.status)}`;
  return checked.expectedContentType === undefined
    ? `${answered}, expected ${expectation(checked)} — passed`
    : `${answered} ${checked.expectedContentType} — passed`;
}
