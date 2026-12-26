import { build as viteBuild } from 'vite';
import { build as bundle } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import './icons.mjs';
import './notices.mjs';
await viteBuild({ base: './', build: { outDir: 'dist', rollupOptions: { input: ['popup.html','batch.html'] } } });
const shared = { bundle: true, target: 'chrome109', minify: true,
  plugins: [{ name: 'raw-text', setup(build) {
    build.onResolve({ filter: /\?raw$/ }, args => ({ path: resolve(args.resolveDir, args.path.slice(0, -4)), namespace: 'raw-text' }));
    build.onLoad({ filter: /.*/, namespace: 'raw-text' }, async args => ({ contents: await readFile(args.path, 'utf8'), loader: 'text' }));
  } }],
};

await bundle({...shared,entryPoints:['src/content.ts','src/background.ts'],outdir:'dist',format:'iife',define:{CK_PACKAGED:'true'}});
await bundle({...shared,entryPoints:['src/batch.ts'],outfile:'dist/gemini-batch.js',format:'iife',loader:{'.css':'empty'},define:{CK_INLINE:'true','import.meta.url':'"about:blank"'},banner:{js:"if(location.origin==='https://gemini.google.com'&&!document.querySelector('ck-batch-modal')){"},footer:{js:'}'},logOverride:{'empty-import-meta':'silent'}});
await bundle({...shared,entryPoints:['src/exporters.ts'],outfile:'dist/offline-export.js',format:'esm'});
