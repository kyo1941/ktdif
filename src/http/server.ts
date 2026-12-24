import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateDiagramFiles, validateDiagramKind, validateDiagramSide } from '../application/diagrams.ts';
import { ReviewError } from '../application/review.ts';
import type { review } from '../application/service.ts';
import { browseDirectories, pickDirectory } from '../infrastructure/directories.ts';

const publicDir = resolve(fileURLToPath(new URL('../../dist/public', import.meta.url)));

const mimeTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

async function serveStatic(pathname: string, response: ServerResponse): Promise<boolean> {
  if (pathname.startsWith('/api/')) return false;
  const relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  if (!relativePath || relativePath.includes('\0')) return false;
  const target = resolve(publicDir, relativePath);
  const rel = relative(publicDir, target);
  if (rel.startsWith('..') || isAbsolute(rel)) return false;
  const contentType = mimeTypes[extname(target)];
  if (!contentType) return false;
  try {
    const contents = await readFile(target);
    const cacheControl = pathname.startsWith('/assets/')
      ? 'public, max-age=31536000, immutable'
      : 'no-cache';
    response.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': cacheControl });
    response.end(contents);
    return true;
  } catch (error) {
    if (pathname === '/' && (error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new ReviewError('UI build not found. Run `npm run build` first.', 503);
    }
    return false;
  }
}

async function body(request: IncomingMessage, maxBytes = 16_384): Promise<Record<string, unknown>> {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new ReviewError('Expected a JSON request.', 415);
  }
  const data = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > maxBytes) throw new ReviewError('Request is too large.', 413);
    data.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(data).toString());
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // Report malformed JSON as a client error.
  }
  throw new ReviewError('Expected a JSON object.');
}

function json(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end(JSON.stringify(value));
}

function integer(value: string | null, label: string) {
  if (value === null || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new ReviewError('Invalid ' + label + '.');
  }
  return Number(value);
}

function string(value: unknown, label: string) {
  if (typeof value !== 'string' || !value || value.includes('\0')) throw new ReviewError('Missing or invalid ' + label + '.');
  return value;
}

export interface ServerOptions {
  defaultRepoPath?: string | null;
  autoExitDelayMs?: number;
  onAutoExit?: () => void;
}

export function createReviewServer(service: ReturnType<typeof review>, options: ServerOptions = {}) {
  const repositories = new Map<string, string>();
  const defaultRepoPath = options.defaultRepoPath ?? null;
  const autoExitDelayMs = options.autoExitDelayMs ?? 0;
  const onAutoExit = options.onAutoExit;

  const activeSessions = new Map<ServerResponse, ReturnType<typeof setInterval>>();
  let hasHadSession = false;
  let autoExitTriggered = false;
  let exitTimer: ReturnType<typeof setTimeout> | null = null;

  const clearExitTimer = () => {
    if (exitTimer !== null) {
      clearTimeout(exitTimer);
      exitTimer = null;
    }
  };

  const scheduleAutoExitIfEmpty = () => {
    if (!hasHadSession || autoExitTriggered || autoExitDelayMs <= 0 || !onAutoExit) return;
    if (activeSessions.size > 0) return;
    clearExitTimer();
    exitTimer = setTimeout(() => {
      exitTimer = null;
      if (activeSessions.size > 0 || autoExitTriggered) return;
      autoExitTriggered = true;
      onAutoExit();
    }, autoExitDelayMs);
  };

  const server = createServer(async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: https://github.com https://*.githubusercontent.com https://github.githubassets.com; media-src 'self' https://github.com https://*.githubusercontent.com; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    try {
      const port = request.socket.localPort;
      const hosts = ['127.0.0.1:' + port, 'localhost:' + port];
      const hostname = request.headers.host;
      if (!hostname || !hosts.includes(hostname) ||
          (request.headers.origin && request.headers.origin !== 'http://' + hostname)) {
        throw new ReviewError('ktdif accepts same-origin requests on localhost.', 403);
      }
      if (!request.url?.startsWith('/') || request.url.startsWith('//')) throw new ReviewError('Invalid request URL.');
      const url = new URL(request.url, 'http://' + hostname);
      const query = url.searchParams;
      if (request.method === 'GET' && await serveStatic(url.pathname, response)) {
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/config') {
        json(response, 200, { defaultRepoPath });
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/session') {
        hasHadSession = true;
        clearExitTimer();
        response.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });
        response.flushHeaders?.();
        response.write(': connected\n\n');
        const heartbeat = setInterval(() => {
          if (!response.writableEnded) {
            response.write(': ping\n\n');
          }
        }, 25_000);
        heartbeat.unref();
        activeSessions.set(response, heartbeat);

        let cleaned = false;
        const cleanup = () => {
          if (cleaned) return;
          cleaned = true;
          clearInterval(heartbeat);
          activeSessions.delete(response);
          scheduleAutoExitIfEmpty();
        };
        request.on('close', cleanup);
        response.on('close', cleanup);
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/directories') {
        const path = query.get('path');
        json(response, 200, await browseDirectories(path === null ? undefined : string(path, 'folder path')));
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/directories/pick') {
        const input = await body(request);
        const initialPath = typeof input.initialPath === 'string' && input.initialPath && !input.initialPath.includes('\0')
          ? input.initialPath
          : undefined;
        json(response, 200, await pickDirectory(initialPath));
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/open') {
        const input = await body(request);
        const root = await service.open(string(input.path, 'repository path'));
        service.touch();
        const id = [...repositories].find(([, path]) => path === root)?.[0] ?? randomUUID();
        repositories.set(id, root);
        const defaults = await service.defaults(root);
        json(response, 200, { id, root, ...defaults });
        return;
      }
      const root = repositories.get(query.get('repo') ?? '');
      if (!root) throw new ReviewError('Open a local Git repository first.', 404);
      // Background polls (analysis status, passive state checks) must not keep idle LSP sessions alive.
      const background = url.pathname === '/api/analysis'
        || url.pathname === '/api/warm/cancel'
        || url.pathname === '/api/prefetch'
        || (url.pathname === '/api/state' && query.get('active') !== '1');
      if (!background) service.touch();

      let result: unknown;
      if (request.method === 'GET' && url.pathname === '/api/refs') {
        result = await service.refs(root);
      } else if (request.method === 'GET' && url.pathname === '/api/state') {
        result = await service.state(root);
      } else if (request.method === 'GET' && url.pathname === '/api/commits') {
        result = await service.commits(root, integer(query.get('offset') ?? '0', 'history offset'), query.get('ref') || undefined);
      } else if (request.method === 'GET' && url.pathname === '/api/commit') {
        result = await service.commit(root, string(query.get('ref'), 'commit'));
      } else if (request.method === 'GET' && url.pathname === '/api/commit-range') {
        result = await service.commitRange(root, string(query.get('from'), 'from commit'), string(query.get('to'), 'to commit'));
      } else if (request.method === 'GET' && url.pathname === '/api/compare') {
        result = await service.compare(root, string(query.get('base'), 'base ref'), string(query.get('head'), 'head ref'));
      } else if (request.method === 'GET' && url.pathname === '/api/pull-requests') {
        result = await service.pullRequests(root);
      } else if (request.method === 'GET' && url.pathname === '/api/pull-requests/description') {
        result = await service.pullRequestDescription(root, integer(query.get('number'), 'pull request number'));
      } else if (request.method === 'POST' && url.pathname === '/api/pull-requests/open') {
        const input = await body(request);
        result = await service.openPullRequest(root, integer(String(input.number), 'pull request number'), { latest: input.latest === true });
      } else if (request.method === 'GET' && url.pathname === '/api/diff') {
        result = await service.diff(root, string(query.get('revision'), 'commit'), integer(query.get('index'), 'file index'));
      } else if (request.method === 'GET' && url.pathname === '/api/file-diff') {
        const leftRevision = query.get('leftRevision');
        const leftPath = query.get('leftPath');
        const rightRevision = query.get('rightRevision');
        const rightPath = query.get('rightPath');
        const left = leftRevision || leftPath
          ? { revision: string(leftRevision, 'left commit'), path: string(leftPath, 'left path') }
          : null;
        const right = rightRevision || rightPath
          ? { revision: string(rightRevision, 'right commit'), path: string(rightPath, 'right path') }
          : null;
        result = await service.fileDiff(root, left, right);
      } else if (request.method === 'GET' && url.pathname === '/api/file') {
        result = await service.file(root, { revision: string(query.get('revision'), 'commit'), path: string(query.get('path'), 'file path') });
      } else if (request.method === 'POST' && url.pathname === '/api/definition') {
        const input = await body(request);
        result = await service.definition(root, {
          revision: string(input.revision, 'commit'),
          path: string(input.path, 'file path'),
        }, input.position);
      } else if (request.method === 'POST' && url.pathname === '/api/navigate') {
        const input = await body(request);
        const mode = input.mode === undefined ? 'auto' : input.mode;
        const allowed = ['auto', 'hierarchy', 'definition', 'references', 'implementations', 'supertypes', 'typeDefinition'];
        if (typeof mode !== 'string' || !allowed.includes(mode)) {
          throw new ReviewError('Invalid navigation mode.');
        }
        const abortController = new AbortController();
        const onClose = () => {
          if (!response.writableEnded) abortController.abort();
        };
        response.on('close', onClose);
        try {
          result = await service.navigate(
            root,
            {
              revision: string(input.revision, 'commit'),
              path: string(input.path, 'file path'),
            },
            input.position,
            mode as 'auto' | 'hierarchy' | 'definition' | 'references' | 'implementations' | 'supertypes' | 'typeDefinition',
            abortController.signal,
          );
        } finally {
          response.off('close', onClose);
        }
      } else if (request.method === 'POST' && url.pathname === '/api/hover') {
        const input = await body(request);
        const abortController = new AbortController();
        const onClose = () => {
          if (!response.writableEnded) abortController.abort();
        };
        response.on('close', onClose);
        try {
          result = {
            hover: await service.hover(
              root,
              {
                revision: string(input.revision, 'commit'),
                path: string(input.path, 'file path'),
              },
              input.position,
              abortController.signal,
            ),
          };
        } finally {
          response.off('close', onClose);
        }
      } else if (request.method === 'POST' && url.pathname === '/api/occurrences') {
        const input = await body(request);
        const abortController = new AbortController();
        const onClose = () => {
          if (!response.writableEnded) abortController.abort();
        };
        response.on('close', onClose);
        try {
          result = {
            occurrences: await service.variableOccurrences(
              root,
              {
                revision: string(input.revision, 'commit'),
                path: string(input.path, 'file path'),
              },
              input.position,
              abortController.signal,
            ),
          };
        } finally {
          response.off('close', onClose);
        }
      } else if (request.method === 'POST' && url.pathname === '/api/hover/type') {
        const input = await body(request);
        const rawOrigin = input.origin && typeof input.origin === 'object' && !Array.isArray(input.origin)
          ? input.origin as Record<string, unknown>
          : null;
        const origin = rawOrigin
          ? {
            path: string(rawOrigin.path, 'origin path'),
            line: typeof rawOrigin.line === 'number' ? rawOrigin.line : -1,
            character: typeof rawOrigin.character === 'number' ? rawOrigin.character : -1,
          }
          : null;
        const qualifier = typeof input.qualifier === 'string' && input.qualifier && !input.qualifier.includes('\0')
          ? input.qualifier
          : undefined;
        const abortController = new AbortController();
        const onClose = () => {
          if (!response.writableEnded) abortController.abort();
        };
        response.on('close', onClose);
        try {
          result = await service.hoverType(
            root,
            {
              revision: string(input.revision, 'commit'),
              typeName: string(input.typeName, 'type name'),
              qualifier,
              origin,
            },
            abortController.signal,
          );
        } finally {
          response.off('close', onClose);
        }
      } else if (request.method === 'POST' && url.pathname === '/api/diagram') {
        const input = await body(request, 262_144);
        const kind = validateDiagramKind(input.kind);
        if (!kind) throw new ReviewError('Invalid diagram kind.');
        const side = validateDiagramSide(input.side);
        const revision = string(input.revision, 'commit');
        const otherRevision = typeof input.otherRevision === 'string' && input.otherRevision
          ? string(input.otherRevision, 'other commit')
          : null;
        const files = validateDiagramFiles(input.files);
        const abortController = new AbortController();
        const onClose = () => {
          if (!response.writableEnded) abortController.abort();
        };
        response.on('close', onClose);
        try {
          result = await service.diagram(
            root,
            { kind, side, revision, otherRevision, files },
            abortController.signal,
          );
        } finally {
          response.off('close', onClose);
        }
      } else if (request.method === 'POST' && url.pathname === '/api/warm') {
        const input = await body(request);
        if (!Array.isArray(input.revisions)) throw new ReviewError('Expected an array of revisions.');
        const revisions = input.revisions.map(rev => string(rev, 'commit'));
        let filesByRevision: Record<string, string[]> | undefined;
        if (input.files && typeof input.files === 'object' && !Array.isArray(input.files)) {
          filesByRevision = {};
          for (const [rev, list] of Object.entries(input.files as Record<string, unknown>)) {
            if (!Array.isArray(list)) continue;
            const validPaths = list
              .filter((p): p is string => typeof p === 'string' && Boolean(p) && !p.includes('\0'))
              .slice(0, 20);
            if (validPaths.length) filesByRevision[string(rev, 'commit')] = validPaths;
          }
        }
        result = { states: service.warm(root, revisions, filesByRevision, input.retry === true) };
      } else if (request.method === 'POST' && url.pathname === '/api/warm/cancel') {
        await body(request);
        service.cancelWarm(root);
        result = { ok: true };
      } else if (request.method === 'POST' && url.pathname === '/api/prefetch') {
        const input = await body(request);
        const revision = string(input.revision, 'commit');
        const baseRevision = typeof input.baseRevision === 'string' && input.baseRevision
          ? string(input.baseRevision, 'base commit')
          : null;
        if (!Array.isArray(input.files)) throw new ReviewError('Expected an array of files.');
        const files = input.files
          .filter((item): item is { before?: unknown; after?: unknown } => Boolean(item && typeof item === 'object'))
          .filter((item): item is { before?: string | null; after: string } =>
            typeof item.after === 'string' && Boolean(item.after) && !item.after.includes('\0'))
          .slice(0, 12)
          .map(item => ({
            before: typeof item.before === 'string' && item.before && !item.before.includes('\0') ? item.before : null,
            after: item.after,
          }));
        result = await service.prefetch(root, revision, files, baseRevision);
      } else if (request.method === 'GET' && url.pathname === '/api/analysis') {
        const raw = query.get('revisions') ?? '';
        const revisions = raw ? raw.split(',').filter(Boolean).map(rev => string(rev, 'commit')) : [];
        result = { states: service.analysisStatus(root, revisions) };
      } else {
        throw new ReviewError('Page not found.', 404);
      }
      if (response.writableEnded || response.destroyed) return;
      json(response, 200, result);
    } catch (error) {
      if (response.writableEnded || response.destroyed) return;
      if (error instanceof ReviewError) {
        if (error.status === 499) return;
        json(response, error.status, { error: error.message, severity: error.severity });
      } else {
        console.error(error);
        json(response, 500, { error: 'The local operation failed. Check the server output for details.' });
      }
    }
  });

  server.on('close', () => {
    clearExitTimer();
    for (const [res, heartbeat] of activeSessions) {
      clearInterval(heartbeat);
      if (!res.writableEnded) res.end();
    }
    activeSessions.clear();
  });

  return server;
}
