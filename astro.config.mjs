// @ts-check
import { defineConfig } from 'astro/config';

import tailwindcss from '@tailwindcss/vite';

import cloudflare from '@astrojs/cloudflare';

import sitemap from '@astrojs/sitemap';

import { createHash } from 'node:crypto';
import { glob, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// A page script that imports a shared chunk (weather.js) makes the browser wait for the script before it even
// asks for the chunk. After the build, each prerendered page gets a modulepreload link for every chunk its
// scripts import, so they all download together.
/** @type {import('astro').AstroIntegration} */
const preloadScriptImports = {
  name: 'preload-script-imports',
  hooks: {
    'astro:build:done': async ({ dir }) => {
      const root = fileURLToPath(dir);
      for await (const page of glob('**/*.html', { cwd: root })) {
        const html = await readFile(`${root}/${page}`, 'utf8');
        const links = new Set();
        for (const [, src] of html.matchAll(/<script type="module" src="(\/_astro\/[^"]+\.js)"[^>]*>/g)) {
          if (page==='index.html') links.add(`<link rel="modulepreload" href="${src}" fetchpriority="high">`);
          const code = await readFile(`${root}${src}`, 'utf8');
          for (const [, chunk] of code.matchAll(/(?:from|import)\s*"\.\/([^"]+\.js)"/g))
            links.add(`<link rel="modulepreload" href="/_astro/${chunk}">`);
        }
        if (links.size) await writeFile(`${root}/${page}`, html.replace('<style>', `${[...links].join('')}<style>`));
      }
      // Pin the HTML and its fingerprinted scripts together across deployments.
      const home = await readFile(root + '/index.html', 'utf8');
      const core = ['/', '/relief.webp', '/relief.txt', ...new Set(
        Array.from(home.matchAll(/(?:src|href)="(\/_astro\/[^"]+\.js)"/g), match => match[1]))];
      const extra = ['/geography.json', '/places.json', '/webcams.json', '/relief-detail.webp', '/avalanche-regions.json'];
      for await (const file of glob('_astro/*.{js,mjs}', {cwd:root})) {
        // The interactive map is loaded dynamically, but must survive the next deployment
        // even on connections that skip optional downloads.
        if (core.includes('/'+file) || /^_astro\/(napoved|vetr)\./.test(file)) continue;
        if (/^_astro\/map\./.test(file)) core.push('/'+file);
        else extra.unshift('/'+file);
      }
      const hash = createHash('sha256').update(home).update(extra.join(','));
      for (const file of [...core,...extra]) {
        if (file!=='/' && !file.startsWith('/_astro/')) hash.update(await readFile(root+file));
      }
      const tiles = [];
      for await (const file of glob('terrain/*.webp',{cwd:root})) tiles.push('/'+file);
      const terrain = createHash('sha256');
      for (const tile of tiles.sort()) terrain.update(tile).update(await readFile(root+tile));
      const worker = await readFile(new URL('./scripts/map-worker.js',import.meta.url),'utf8');
      const config = `const VERSION='${hash.digest('hex').slice(0,16)}',CORE=${JSON.stringify(core)},EXTRA=${JSON.stringify(extra)};\n`;
      await writeFile(root+'/sw.js',config+`const TERRAIN='agregator-terrain-${terrain.digest('hex').slice(0,16)}',TILES=${JSON.stringify(tiles)};\n`+worker);
    },
  },
};

// https://astro.build/config
export default defineConfig({
  // Production origin: canonical links, social tags, sitemap and robots.txt are built from it.
  site: 'https://agregator.app',
  // Pages build to folders (/napoved/index.html) and Cloudflare redirects /napoved to /napoved/, so links,
  // canonicals and the sitemap all end in a slash. trailingSlash stays at its default: 'always' makes the dev
  // server answer /api/source with 404 before the Worker sees it.
  devToolbar: { enabled: false },
  session: false,
  output: 'server',
  // CSS goes into the page itself: no stylesheet requests hold up the first render.
  build: { inlineStylesheets: 'always' },

  vite: {
    plugins: [tailwindcss()],
    // FAKE_DATA=1 npm run dev: made-up wind history on the map, see src/lib/trail.ts. Off in builds.
    define: { __FAKE_DATA__: JSON.stringify(process.env.FAKE_DATA === '1' && process.argv.includes('dev')) }
  },

  adapter: cloudflare(),
  // /vetr/ is password-protected and not for search engines.
  integrations: [preloadScriptImports, sitemap({ filter: page => !page.includes('/vetr/'), namespaces: { news: false, xhtml: false, image: false, video: false } })]
});