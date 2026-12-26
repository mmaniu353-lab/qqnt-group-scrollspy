import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'manifest.json'), 'utf8'));
const distDir = path.join(rootDir, 'dist');
const stageDir = path.join(distDir, 'qqnt-group-scrollspy');
const zipPath = path.join(distDir, `qqnt-group-scrollspy-v${manifest.version}.zip`);

fs.rmSync(stageDir, { recursive: true, force: true });
fs.mkdirSync(stageDir, { recursive: true });

// 仅打包 LiteLoaderQQNT 插件运行必需文件（精简干净，不夹带 demo/showcase/docs/assets）
const includeEntries = ['manifest.json', 'LICENSE', 'COMMERCIAL-LICENSE.md', 'README.md', 'src'];
for (const entry of includeEntries) {
  const from = path.join(rootDir, entry);
  const to = path.join(stageDir, entry);
  if (fs.statSync(from).isDirectory()) {
    fs.cpSync(from, to, { recursive: true });
  } else {
    fs.copyFileSync(from, to);
  }
}

fs.rmSync(zipPath, { force: true });

if (process.platform === 'win32') {
  execFileSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `Compress-Archive -Path '${stageDir}\\*' -DestinationPath '${zipPath}' -Force`
    ],
    { stdio: 'inherit' }
  );
} else {
  execFileSync('zip', ['-r', '-q', zipPath, '.'], { cwd: stageDir, stdio: 'inherit' });
}

fs.rmSync(stageDir, { recursive: true, force: true });
const sizeKB = (fs.statSync(zipPath).size / 1024).toFixed(1);
console.log(JSON.stringify({ status: 'OK', zip: zipPath, sizeKB: Number(sizeKB) }, null, 2));
