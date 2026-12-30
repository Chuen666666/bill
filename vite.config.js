import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {defineConfig} from 'vite';

const read = (path) => readFileSync(new URL(path, import.meta.url));

export default defineConfig({
    server: {proxy: {'/api': 'http://127.0.0.1:8787'}},
    plugins: [
        {
            name: 'bill-service-worker',
            apply: 'build',
            generateBundle: {
                order: 'post',
                handler(_, bundle) {
                    const worker = read('./src/service-worker.js');
                    const manifest = read('./public/manifest.webmanifest');
                    const icons = JSON.parse(manifest).icons.map((icon) => icon.src);
                    const publicFiles = [
                        'theme-init.js',
                        'manifest.webmanifest',
                        'icons/apple-touch-icon.png',
                        ...icons
                    ];
                    const hash = createHash('sha256').update(worker);

                    for (const path of publicFiles) hash.update(read('./public/' + path));
                    for (const asset of Object.values(bundle))
                        hash.update(asset.type === 'chunk' ? asset.code : asset.source);

                    const files = [
                        './',
                        ...Object.keys(bundle).filter((path) => path.startsWith('assets/')),
                        ...publicFiles
                    ];
                    const version = hash.digest('hex').slice(0, 20);
                    this.emitFile({
                        type: 'asset',
                        fileName: 'sw.js',
                        source:
                            'const VERSION = ' +
                            JSON.stringify(version) +
                            ';\nconst FILES = ' +
                            JSON.stringify(files) +
                            ';\n' +
                            worker
                    });
                }
            }
        }
    ]
});
