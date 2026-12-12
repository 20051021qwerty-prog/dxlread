import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const srcDir = path.join(__dirname, 'src');
const outDir = path.join(rootDir, 'dist', 'dxlread', 'app');
const androidAssetsDir = path.join(rootDir, 'android', 'app', 'src', 'main', 'assets', 'app');

function copyDirRecursive(src, dest) {
  ensureDir(dest);
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function cleanDir(dir) {
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  fs.mkdirSync(dir, { recursive: true });
}

function copyFile(src, dest) {
  ensureDir(path.dirname(dest));
  fs.copyFileSync(src, dest);
}

async function build() {
  cleanDir(outDir);

  // 1. 打包主应用 JS（精简，不含 KaTeX / Mermaid / html-to-image，这三者全部按需懒加载）
  await esbuild.build({
    entryPoints: [path.join(srcDir, 'main.js')],
    bundle: true,
    minify: true,
    format: 'iife',
    target: ['chrome100', 'edge100'],
    outfile: path.join(outDir, 'app.js'),
  });

  // 2. 打包懒加载模块：html-to-image（仅导出长图时加载）
  await esbuild.build({
    entryPoints: [path.join(__dirname, 'node_modules', 'html-to-image', 'es', 'index.js')],
    bundle: true,
    minify: true,
    format: 'iife',
    globalName: 'DxlHtmlToImage',
    target: ['chrome100', 'edge100'],
    outfile: path.join(outDir, 'vendor', 'html-to-image.min.js'),
  });

  // 3. 复制并压缩静态 HTML 与 CSS
  copyFile(path.join(srcDir, 'index.html'), path.join(outDir, 'index.html'));
  await esbuild.build({
    entryPoints: [path.join(srcDir, 'styles.css')],
    bundle: true,
    minify: true,
    outfile: path.join(outDir, 'styles.css'),
  });

  // 4. 复制 KaTeX（按需懒加载，字体仅保留 woff2 极大幅度减重）
  const katexDist = path.join(__dirname, 'node_modules', 'katex', 'dist');
  const katexOut = path.join(outDir, 'vendor', 'katex');
  copyFile(path.join(katexDist, 'katex.min.js'), path.join(katexOut, 'katex.min.js'));
  // 清理 katex.min.css 里多余的 woff/ttf 回退声明，保持字体干净且不触发404
  let katexCss = fs.readFileSync(path.join(katexDist, 'katex.min.css'), 'utf8');
  katexCss = katexCss.replace(/,url\(fonts\/[^)]+\.(?:woff|ttf)\) format\("(?:woff|truetype)"\)/g, '');
  ensureDir(katexOut);
  fs.writeFileSync(path.join(katexOut, 'katex.min.css'), katexCss, 'utf8');

  const katexFontsDir = path.join(katexDist, 'fonts');
  const katexFontsOut = path.join(katexOut, 'fonts');
  ensureDir(katexFontsOut);
  for (const f of fs.readdirSync(katexFontsDir)) {
    if (f.endsWith('.woff2')) {
      copyFile(path.join(katexFontsDir, f), path.join(katexFontsOut, f));
    }
  }

  // 5. 复制 Mermaid（按需懒加载，仅含 mermaid 代码块时加载）
  const mermaidSrc = path.join(__dirname, 'node_modules', 'mermaid', 'dist', 'mermaid.min.js');
  copyFile(mermaidSrc, path.join(outDir, 'vendor', 'mermaid', 'mermaid.min.js'));

  // 6. 同步输出到 Android WebView assets 目录（如存在 android/app 目录则同步）
  if (fs.existsSync(path.join(rootDir, 'android', 'app'))) {
    cleanDir(androidAssetsDir);
    copyDirRecursive(outDir, androidAssetsDir);
    console.log('Android assets synced ->', androidAssetsDir);
  }

  console.log('Frontend build complete ->', outDir);
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
