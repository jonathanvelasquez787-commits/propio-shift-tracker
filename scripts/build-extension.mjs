import { rollup } from 'rollup';
import { zipFiles } from './zip-lib.mjs';
import { mkdir, copyFile, writeFile, readFile, rm, cp, access } from 'node:fs/promises';
import path from 'node:path';
const root = process.cwd();
const out = path.resolve(process.argv[2] || 'work/propio-bridge');
if (out === root || out.startsWith(path.join(root, 'js') + path.sep)) throw new Error('Invalid extension output');
await mkdir(out, { recursive: true });
for (const legacy of ['portal-history.js', 'propio-resumen.user.js', 'summary-content.js']) await rm(path.join(out, legacy), { force: true });
const bundle = await rollup({ input: path.join(root, 'extension/propio-bridge/worker.js') });
await bundle.write({ file: path.join(out, 'worker.js'), format: 'es', inlineDynamicImports: true });
await bundle.close();
const portal = await rollup({ input: path.join(root, 'extension/propio-bridge/portal-content.js') });
await portal.write({ file: path.join(out, 'portal-content.js'), format: 'iife', inlineDynamicImports: true });
await portal.close();
const portalV2 = await rollup({ input: path.join(root, 'extension/propio-bridge/v2-portal-content.js') });
await portalV2.write({ file: path.join(out, 'v2-portal-content.js'), format: 'iife', inlineDynamicImports: true });
await portalV2.close();
const original = await rollup({ input: path.join(root, 'extension/propio-bridge/original-portal-entry.js') });
await original.write({ file: path.join(out, 'original-portal-content.js'), format: 'iife', inlineDynamicImports: true });
await original.close();
for (const name of ['manifest.json', 'tracker-content.js', 'panel-guard.js', 'ventanita.html', 'popup.css', 'portal-dark.css', 'README.md', 'workspace.html', 'workspace.css', 'workspace.js', 'workspace-page.js', 'workspace-settings.js', 'workspace-setup.js', 'workspace-preferences.json', 'classic-portal.js']) {
  await copyFile(path.join(root, 'extension/propio-bridge', name), path.join(out, name));
}
await mkdir(path.join(out, 'icons'), { recursive: true });
for (const size of [16, 32, 48, 128]) await copyFile(path.join(root, `extension/propio-bridge/icons/icon-${size}.png`), path.join(out, `icons/icon-${size}.png`));
await mkdir(path.join(out, 'tools'), { recursive: true });
const toolZips = {
  'Reparar-notas.zip': [['Reparar-notas.bat', 'Reparar-notas.bat'], ['scripts/install-desktop-workspace.ps1', 'scripts/install-desktop-workspace.ps1'], ['windows/Open-Chrome-And-Notes.cs', 'windows/Open-Chrome-And-Notes.cs']],
  'Optimizar-Interpreter-y-Chrome.zip': [['herramientas-windows/optimizar-interpreter/optimizar_interpreter.bat', 'optimizar_interpreter.bat'], ['herramientas-windows/optimizar-interpreter/optimizar_chrome.ps1', 'optimizar_chrome.ps1']],
  'Grabadora.zip': ['grabadora.pyw', 'crear_exe.bat', 'grabadora.ico', 'timbre-propio.wav'].map(file => [`herramientas-windows/grabadora/${file}`, file])
};
for (const [zipName, files] of Object.entries(toolZips)) await writeFile(path.join(out, 'tools', zipName), zipFiles(await Promise.all(files.map(async ([source, name]) => ({ name, data: await readFile(path.join(root, source)) })))));
// Copia de la app dentro de la extension (panel lateral). Se toma de la web ya armada (public/).
// Las rutas /assets/... de la app funcionan igual: en una extension "/" es la raiz de la extension.
const appDir = path.resolve(process.argv[3] || path.join(root, 'public'));
const appHtml = await readFile(path.join(appDir, 'app.html'), 'utf8').catch(() => '');
if (appHtml) {
  await rm(path.join(out, 'assets'), { recursive: true, force: true });
  await cp(path.join(appDir, 'assets'), path.join(out, 'assets'), { recursive: true });
  await cp(path.join(appDir, 'css'), path.join(out, 'css'), { recursive: true });
  await mkdir(path.join(out, 'icons'), { recursive: true });
  await copyFile(path.join(appDir, 'icons/app-icon.svg'), path.join(out, 'icons/app-icon.svg'));
  await cp(path.join(appDir, 'img'), path.join(out, 'img'), { recursive: true });
  // Fuera lo que una extension no puede o no debe cargar: analitica remota, monitoreo, service worker.
  const panel = appHtml
    .replace(/<script[^>]*(?:_vercel\/insights|monitoring\.js|register-sw\.js)[^>]*><\/script>\s*/g, '')
    .replace(/<link[^>]*rel="manifest"[^>]*>\s*/g, '')
    .replace('<head>', '<head>\n<script src="/panel-guard.js"></script>\n<script src="/tracker-content.js"></script>');
  await writeFile(path.join(out, 'panel.html'), panel);
}
const version = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version;
const manifest = JSON.parse(await readFile(path.join(out, 'manifest.json'), 'utf8'));
await writeFile(path.join(out, 'release.json'), JSON.stringify({ appVersion: version, extensionVersion: manifest.version }, null, 2));
console.log(`Extension built: ${out}`);
