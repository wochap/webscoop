import { Buffer } from 'node:buffer';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { build } from 'esbuild';

const HERE = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(await readFile(join(HERE, 'package.json'), 'utf8'));

// Keep in sync with packages/core/src/extension/protocol.ts
const FIREFOX_GECKO_ID = 'webscoop@wochap.dev';
const CHROMIUM_MANIFEST_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA4Csbk8WDFawozJkmYsMP813yHZZt5a7eQFaTPkkGdBBWvbQFMnutZMlLRmIzWXZ4Uu+pvTWN7ROO7LwNAwlR/3k6qS4WRnF52bu20u1h+V3tJgMsrrMXsJubA2N4erbRN0PWycqaHyVjp+6pc1VRXQGUIlOb6ixrUi+Ejnwzl9cAuP0sY5a8a5v44Yomcz9bmMT4lnvFsAoFRJCEmqCo/U4k+DFfjDL9gis40YacdRcRAv0VDQIuxAAruUKq264gRyImZrvaWu4/gvhvLdgf12YWFTLw0bOnIh96+16J9etnm/lJ3dI0jMGsUAXindBiu3T8MV5KbKNDLzEXc+lqnwIDAQAB';

// --- Minimal pure-Node PNG encoder for crisp 16x16 & 32x32 toolbar state icons ---

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodeRgbaPng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter: None
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }

  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function hexToRgba(hex, a = 255) {
  const clean = hex.replace('#', '');
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
    a,
  ];
}

/**
 * Draw the D1 webscoop toolbar icon (rounded browser frame + right sidebar split or active dot)
 * at `size`x`size` (16 or 32).
 */
function renderToolbarIcon(size, strokeHex, variant) {
  const buf = Buffer.alloc(size * size * 4);
  const stroke = hexToRgba(strokeHex, 255);
  const setPx = (x, y, rgba) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const i = (y * size + x) * 4;
    buf[i] = rgba[0];
    buf[i + 1] = rgba[1];
    buf[i + 2] = rgba[2];
    buf[i + 3] = rgba[3];
  };

  const scale = size / 16;
  const x0 = Math.round(2 * scale);
  const x1 = Math.round(14 * scale) - 1;
  const y0 = Math.round(3 * scale);
  const y1 = Math.round(13 * scale) - 1;
  const t = Math.max(1, Math.round(1.4 * scale));
  const splitX = Math.round(10 * scale);

  // Outer rectangle border
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const onBorder = x < x0 + t || x > x1 - t || y < y0 + t || y > y1 - t;
      const isCorner =
        (x === x0 && y === y0) ||
        (x === x1 && y === y0) ||
        (x === x0 && y === y1) ||
        (x === x1 && y === y1);
      if (onBorder && !isCorner) {
        setPx(x, y, stroke);
      }
    }
  }

  if (variant === 'filled-sidebar') {
    for (let y = y0 + t; y <= y1 - t; y++) {
      for (let x = splitX; x <= x1 - t; x++) {
        setPx(x, y, stroke);
      }
    }
  } else if (variant === 'dot') {
    const cx = Math.round(6 * scale);
    const cy = Math.round(8 * scale);
    const r = Math.max(1.4, 1.8 * scale);
    for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
      for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
        if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) {
          setPx(x, y, stroke);
        }
      }
    }
  } else {
    // Sidebar divider line
    for (let y = y0 + t; y <= y1 - t; y++) {
      for (let dx = 0; dx < t; dx++) {
        setPx(splitX + dx, y, stroke);
      }
    }
  }

  return encodeRgbaPng(size, size, buf);
}

const ICON_SPECS = [
  ['idle', '#9397ab', 'split'],
  ['configuring', '#9184d9', 'filled-sidebar'],
  ['pending', '#e6c98f', 'split'],
  ['ro', '#85cad4', 'dot'],
  ['rw', '#9fdcbc', 'dot'],
  ['expired', '#f0a9a9', 'split'],
];

const RESTRICTED_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>webscoop — Restricted page</title>
  <link rel="stylesheet" href="restricted.css" />
</head>
<body>
  <div class="ws-restricted" data-ws="restricted-popup">
    <div class="ws-restricted-header">
      <span class="ws-restricted-brand">web<span>scoop</span></span>
      <span class="ws-restricted-pill">Restricted page</span>
      <span class="ws-restricted-meta">popup fallback</span>
    </div>
    <div class="ws-restricted-body">
      <div class="ws-restricted-url">
        <span id="ws-restricted-url-text">chrome://* · about:* · moz-extension://*</span>
      </div>
      <div class="ws-restricted-copy">
        Browsers block sidebar injection on internal pages. Switch to an <code>http://</code> or <code>https://</code> tab to open the full panel.
      </div>
    </div>
  </div>
  <script src="restricted.js"></script>
</body>
</html>
`;

const RESTRICTED_CSS = `* {
  box-sizing: border-box;
}
html, body {
  margin: 0;
  padding: 0;
  width: 320px;
  background: #161826;
  color: #e9e9ed;
  font: 400 12px/1.4 Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  color-scheme: dark;
}
.ws-restricted {
  width: 320px;
  display: flex;
  flex-direction: column;
  background: #161826;
  overflow: hidden;
}
.ws-restricted-header {
  height: 36px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 12px;
  border-bottom: 1px solid #292b31;
}
.ws-restricted-brand {
  font: 600 12.5px/1 Inter, system-ui, sans-serif;
}
.ws-restricted-brand span {
  color: #d2cefd;
}
.ws-restricted-pill {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 7px;
  border-radius: 9px;
  border: 1px solid #3f424d;
  color: #b2b6ca;
  font: 500 10.5px/1 Inter, system-ui, sans-serif;
}
.ws-restricted-meta {
  margin-left: auto;
  font: 400 10px/1 "JetBrains Mono", ui-monospace, monospace;
  color: #9397ab;
}
.ws-restricted-body {
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.ws-restricted-url {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
  border-radius: 5px;
  background: #292b31;
  font: 400 10.5px/1.3 "JetBrains Mono", ui-monospace, monospace;
  color: #b2b6ca;
}
.ws-restricted-url span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ws-restricted-copy {
  font-size: 11px;
  line-height: 1.45;
  color: #b2b6ca;
}
.ws-restricted-copy code {
  font-family: "JetBrains Mono", ui-monospace, monospace;
  color: #e4e7f5;
}
`;

const baseManifest = {
  manifest_version: 3,
  name: 'webscoop',
  version: pkg.version,
  description: 'Share individual browser tabs with local webscoop agents using scoped, revocable capability tokens.',
  permissions: ['nativeMessaging', 'tabs', 'scripting', 'activeTab', 'clipboardWrite'],
  host_permissions: ['http://*/*', 'https://*/*'],
  icons: {
    16: 'icons/icon-idle-16.png',
    32: 'icons/icon-idle-32.png',
  },
  action: {
    default_title: 'webscoop — Click to share this tab (Alt+Shift+W)',
    default_icon: {
      16: 'icons/icon-idle-16.png',
      32: 'icons/icon-idle-32.png',
    },
  },
  commands: {
    'toggle-sidebar': {
      suggested_key: {
        default: 'Alt+Shift+W',
      },
      description: 'Toggle the webscoop tab-sharing sidebar',
    },
  },
};

async function buildTarget(target) {
  const outDir = join(HERE, 'dist', target);
  const iconsDir = join(outDir, 'icons');
  const restrictedDir = join(outDir, 'restricted');
  await mkdir(iconsDir, { recursive: true });
  await mkdir(restrictedDir, { recursive: true });

  await build({
    entryPoints: {
      background: join(HERE, 'src/background.ts'),
      content: join(HERE, 'src/content.ts'),
      'restricted/restricted': join(HERE, 'src/restricted.ts'),
    },
    outdir: outDir,
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: target === 'firefox' ? 'firefox128' : 'chrome120',
    define: {
      __WEBSCOOP_BROWSER__: JSON.stringify(target),
      __WEBSCOOP_EXT_VERSION__: JSON.stringify(pkg.version),
    },
    sourcemap: false,
    logLevel: 'warning',
  });

  await Promise.all(
    ICON_SPECS.flatMap(([name, color, variant]) => [
      writeFile(join(iconsDir, `icon-${name}-16.png`), renderToolbarIcon(16, color, variant)),
      writeFile(join(iconsDir, `icon-${name}-32.png`), renderToolbarIcon(32, color, variant)),
    ]),
  );

  await Promise.all([
    writeFile(join(restrictedDir, 'restricted.html'), RESTRICTED_HTML, 'utf8'),
    writeFile(join(restrictedDir, 'restricted.css'), RESTRICTED_CSS, 'utf8'),
  ]);

  const manifest =
    target === 'firefox'
      ? {
          ...baseManifest,
          background: { scripts: ['background.js'] },
          browser_specific_settings: {
            gecko: {
              id: FIREFOX_GECKO_ID,
              strict_min_version: '128.0',
            },
          },
        }
      : {
          ...baseManifest,
          key: CHROMIUM_MANIFEST_KEY,
          background: { service_worker: 'background.js' },
        };

  await writeFile(join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

await Promise.all([buildTarget('firefox'), buildTarget('chromium')]);
