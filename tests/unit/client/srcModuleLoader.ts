import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The root package.json has "type": "commonjs", while src/ has no package.json with "type": "module",
// so node --test cannot load ESM files from src/ directly. Read the source from disk, strip types
// using built-in stripTypeScriptTypes, and execute as ESM via a data: URL with resolved import paths.
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const srcDirPrefix = resolve(repoRoot, 'src') + '/';
const moduleUrlCache = new Map<string, string>();
const PHASER_STUB_URL = `data:text/javascript,${encodeURIComponent(
    'const C = class {}; export default new Proxy({ Scenes: { Events: { SHUTDOWN: "shutdown" } } }, { get: (t, k) => (k in t ? t[k] : C) });'
)}`;

function buildModuleUrl(absPath: string): string {
    const cached = moduleUrlCache.get(absPath);
    if (cached !== undefined) return cached;
    const source = readFileSync(absPath, 'utf8');
    let code = stripTypeScriptTypes(source, { mode: 'strip' });
    code = code.replace(/import\.meta\.env/g, '({ BASE_URL: "/", VITE_ASSET_VERSION: "test" })');
    const dir = dirname(absPath);
    code = code.replace(
        /((?:from|import)\s*["'])([^"']+)(["'])/g,
        (match: string, prefix: string, spec: string, suffix: string): string => {
            if (spec === 'phaser') return prefix + PHASER_STUB_URL + suffix;
            if (!spec.startsWith('.')) return match;
            let target = resolve(dir, spec);
            if (!extname(target)) target += '.ts';
            const targetUrl =
                target.startsWith(srcDirPrefix) && target.endsWith('.ts')
                    ? buildModuleUrl(target)
                    : pathToFileURL(target).href;
            return prefix + targetUrl + suffix;
        }
    );
    const url = `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`;
    moduleUrlCache.set(absPath, url);
    return url;
}

export async function loadSrcModule<T>(relativePath: string): Promise<T> {
    const url = buildModuleUrl(resolve(repoRoot, relativePath));
    return (await import(url)) as T;
}
