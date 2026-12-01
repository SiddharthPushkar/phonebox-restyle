import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.dirname(__filename);
const WWW = path.join(ROOT, 'android', 'app', 'src', 'main', 'assets', 'www');
const AGENT = path.join(ROOT, 'agent', 'PhoneBox.Agent');
const PAGES = path.join(ROOT, 'tools', 'pages');

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

function getVersion() {
  const csproj = fs.readFileSync(path.join(AGENT, 'PhoneBox.Agent.csproj'), 'utf-8');
  const match = csproj.match(/<Version>([^<]+)<\/Version>/);
  return match ? match[1] : '0.9.31';
}

function demoTag({ panel = false, relay = false } = {}) {
  return `<script src="../demo.js" data-version="${getVersion()}"${panel ? ' data-panel' : ''}${relay ? ' data-relay' : ''}></script>\n`;
}

function landingHtml() {
  const count = (name) => JSON.parse(fs.readFileSync(path.join(AGENT, name), 'utf-8')).length;
  let html = fs.readFileSync(path.join(PAGES, 'index.html'), 'utf-8');
  const replacements = {
    widgets: String(count('widgets.json')),
    templates: String(count('templates.json')),
    version: getVersion(),
  };
  for (const [key, value] of Object.entries(replacements)) {
    html = html.replaceAll(`{{${key}}}`, value);
  }
  return html;
}

function panelHtml(relay = false) {
  const html = fs.readFileSync(path.join(WWW, 'index.html'), 'utf-8');
  const tag = '<script type="module" src="main.js"></script>';
  return html.replace(tag, demoTag({ panel: true, relay }) + tag);
}

function settingsHtml(relay = false) {
  const html = fs.readFileSync(path.join(AGENT, 'settings.html'), 'utf-8');
  return html
    .replace('<script>', demoTag({ relay }) + '<script>')
    .replaceAll('href="/favicon.ico"', 'href="../favicon.ico"')
    .replaceAll('src="/favicon.ico"', 'src="../favicon.ico"');
}

function buildStaticSite(outDir) {
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(outDir, 'panel'), { recursive: true });
  fs.mkdirSync(path.join(outDir, 'settings'), { recursive: true });
  fs.mkdirSync(path.join(outDir, 'pair'), { recursive: true });

  fs.copyFileSync(path.join(PAGES, 'demo.js'), path.join(outDir, 'demo.js'));
  fs.writeFileSync(path.join(outDir, 'index.html'), landingHtml(), 'utf-8');
  for (const name of ['widgets.json', 'templates.json']) {
    fs.copyFileSync(path.join(AGENT, name), path.join(outDir, name));
  }
  fs.copyFileSync(path.join(ROOT, 'public', 'favicon.svg'), path.join(outDir, 'favicon.ico'));
  fs.copyFileSync(path.join(ROOT, 'public', 'favicon.svg'), path.join(outDir, 'favicon.svg'));
  fs.cpSync(WWW, path.join(outDir, 'panel'), { recursive: true });
  fs.writeFileSync(path.join(outDir, 'panel', 'index.html'), panelHtml(false), 'utf-8');
  fs.writeFileSync(path.join(outDir, 'settings', 'index.html'), settingsHtml(false), 'utf-8');
  fs.copyFileSync(path.join(PAGES, 'pair.html'), path.join(outDir, 'pair', 'index.html'));
  console.log(`web demo written to ${outDir}`);
}

if (process.argv.includes('--build')) {
  buildStaticSite(path.join(ROOT, '_site'));
  process.exit(0);
}

const EVENTS = [];
const SSE_CLIENTS = new Set();

function relay(kind, data) {
  const seq = (EVENTS.length ? EVENTS[EVENTS.length - 1].seq : 0) + 1;
  const entry = { seq, kind, data };
  EVENTS.push(entry);
  if (EVENTS.length > 100) {
    EVENTS.splice(0, EVENTS.length - 100);
  }
  const msg = `id: ${entry.seq}\nevent: ${entry.kind}\ndata: ${JSON.stringify(entry.data)}\n\n`;
  for (const res of SSE_CLIENTS) {
    try {
      res.write(msg);
    } catch {
      SSE_CLIENTS.delete(res);
    }
  }
  return seq;
}

function parseBody(rawBuffer) {
  const raw = (rawBuffer ? rawBuffer.toString('utf-8') : '').trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function handleWebhook(method, urlPath, bodyBuffer) {
  if (method !== 'POST' && method !== 'PUT') return null;
  if (urlPath.startsWith('/api/push/')) {
    const key = decodeURIComponent(urlPath.slice(10));
    return { ok: true, seq: relay('push', { key, value: parseBody(bodyBuffer) }) };
  }
  if (urlPath === '/api/notify') {
    const d = parseBody(bodyBuffer);
    const payload = d && typeof d === 'object' && !Array.isArray(d) ? d : { text: d == null ? '' : String(d) };
    return { ok: true, seq: relay('notify', payload) };
  }
  if (urlPath.startsWith('/api/goto/')) {
    return { ok: true, seq: relay('goto', { page: decodeURIComponent(urlPath.slice(10)) }) };
  }
  if (urlPath === '/api/refresh') {
    return { ok: true, seq: relay('refresh', null) };
  }
  if (urlPath === '/api/ask') {
    const d = parseBody(bodyBuffer);
    return { ok: true, seq: relay('ask', d && typeof d === 'object' && !Array.isArray(d) ? d : null) };
  }
  return null;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function serveStatic(urlPath) {
  if (urlPath === '/' || urlPath === '/index.html') {
    return { ctype: MIME_TYPES['.html'], data: Buffer.from(landingHtml(), 'utf-8') };
  }
  if (urlPath === '/demo.js') {
    return { ctype: MIME_TYPES['.js'], data: fs.readFileSync(path.join(PAGES, 'demo.js')) };
  }
  if (urlPath === '/widgets.json' || urlPath === '/templates.json') {
    return { ctype: MIME_TYPES['.json'], data: fs.readFileSync(path.join(AGENT, urlPath.slice(1))) };
  }
  if (urlPath === '/favicon.ico' || urlPath === '/favicon.svg') {
    return { ctype: MIME_TYPES['.svg'], data: fs.readFileSync(path.join(ROOT, 'public', 'favicon.svg')) };
  }
  if (urlPath === '/panel/' || urlPath === '/panel/index.html') {
    return { ctype: MIME_TYPES['.html'], data: Buffer.from(panelHtml(true), 'utf-8') };
  }
  if (urlPath === '/settings/' || urlPath === '/settings/index.html') {
    return { ctype: MIME_TYPES['.html'], data: Buffer.from(settingsHtml(true), 'utf-8') };
  }
  if (urlPath === '/pair/' || urlPath === '/pair/index.html') {
    return { ctype: MIME_TYPES['.html'], data: fs.readFileSync(path.join(PAGES, 'pair.html')) };
  }
  if (urlPath.startsWith('/panel/')) {
    const rel = urlPath.slice('/panel/'.length);
    const resolved = path.resolve(WWW, rel);
    const wwwRoot = path.resolve(WWW) + path.sep;
    if (resolved.startsWith(wwwRoot) && fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      const ext = path.extname(resolved);
      return {
        ctype: MIME_TYPES[ext] || 'application/octet-stream',
        data: fs.readFileSync(resolved),
      };
    }
  }
  return null;
}

function sendResponse(res, statusCode, contentType, bodyBuffer, extraHeaders = {}) {
  res.writeHead(statusCode, {
    'Content-Type': contentType,
    'Content-Length': Buffer.byteLength(bodyBuffer),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(bodyBuffer);
}

const server = http.createServer((req, res) => {
  const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const urlPath = parsedUrl.pathname;

  if (urlPath === '/demo/events') {
    const lastHeader = Number(req.headers['last-event-id'] || 0);
    const lastSeq = lastHeader || (EVENTS.length ? EVENTS[EVENTS.length - 1].seq : 0);

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
    });

    for (const e of EVENTS) {
      if (e.seq > lastSeq) {
        res.write(`id: ${e.seq}\nevent: ${e.kind}\ndata: ${JSON.stringify(e.data)}\n\n`);
      }
    }

    SSE_CLIENTS.add(res);
    const keepAlive = setInterval(() => {
      try {
        res.write(': keep-alive\n\n');
      } catch {
        clearInterval(keepAlive);
        SSE_CLIENTS.delete(res);
      }
    }, 15000);

    req.on('close', () => {
      clearInterval(keepAlive);
      SSE_CLIENTS.delete(res);
    });
    return;
  }

  if (urlPath === '/panel' || urlPath === '/settings' || urlPath === '/pair') {
    sendResponse(res, 301, 'text/plain; charset=utf-8', Buffer.alloc(0), { Location: `${urlPath}/` });
    return;
  }

  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    const bodyBuffer = chunks.length ? Buffer.concat(chunks) : null;
    const webhookPath = urlPath.startsWith('/agent/api/') ? urlPath.slice('/agent'.length) : urlPath;
    const reply = handleWebhook(req.method || 'GET', webhookPath, bodyBuffer);
    if (reply !== null) {
      sendResponse(res, 200, MIME_TYPES['.json'], Buffer.from(JSON.stringify(reply), 'utf-8'));
      return;
    }

    if (urlPath.startsWith('/api/')) {
      sendResponse(
        res,
        404,
        MIME_TYPES['.json'],
        Buffer.from('{"error":"the demo answers this in the browser (tools/pages/demo.js)"}', 'utf-8')
      );
      return;
    }

    try {
      const hit = serveStatic(urlPath);
      if (hit) {
        sendResponse(res, 200, hit.ctype, hit.data);
        return;
      }
    } catch (err) {
      sendResponse(res, 500, 'text/plain; charset=utf-8', Buffer.from(String(err), 'utf-8'));
      return;
    }

    sendResponse(res, 404, 'text/plain; charset=utf-8', Buffer.from('not found', 'utf-8'));
  });
});

server.listen(PORT, HOST, () => {
  console.log(`PhoneBox demo listening on http://${HOST}:${PORT}/`);
});
