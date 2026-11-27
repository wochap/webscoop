import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const HERE = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(await readFile(join(HERE, 'package.json'), 'utf8'));

// Keep in sync with packages/core/src/extension/protocol.ts
const FIREFOX_GECKO_ID = 'webscoop@wochap.dev';
const CHROMIUM_MANIFEST_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA4Csbk8WDFawozJkmYsMP813yHZZt5a7eQFaTPkkGdBBWvbQFMnutZMlLRmIzWXZ4Uu+pvTWN7ROO7LwNAwlR/3k6qS4WRnF52bu20u1h+V3tJgMsrrMXsJubA2N4erbRN0PWycqaHyVjp+6pc1VRXQGUIlOb6ixrUi+Ejnwzl9cAuP0sY5a8a5v44Yomcz9bmMT4lnvFsAoFRJCEmqCo/U4k+DFfjDL9gis40YacdRcRAv0VDQIuxAAruUKq264gRyImZrvaWu4/gvhvLdgf12YWFTLw0bOnIh96+16J9etnm/lJ3dI0jMGsUAXindBiu3T8MV5KbKNDLzEXc+lqnwIDAQAB';

const baseManifest = {
  manifest_version: 3,
  name: 'webscoop',
  version: pkg.version,
  description: 'Share individual browser tabs with local webscoop agents using scoped, revocable capability tokens.',
  permissions: ['nativeMessaging', 'tabs', 'scripting', 'activeTab'],
  host_permissions: ['http://*/*', 'https://*/*'],
  content_scripts: [
    {
      matches: ['http://*/*', 'https://*/*'],
      js: ['content.js'],
      run_at: 'document_idle',
    },
  ],
};

async function buildTarget(target) {
  const outDir = join(HERE, 'dist', target);
  await mkdir(outDir, { recursive: true });

  await build({
    entryPoints: {
      background: join(HERE, 'src/background.ts'),
      content: join(HERE, 'src/content.ts'),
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
