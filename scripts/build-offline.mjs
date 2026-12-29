/**
 * 零依赖离线单文件构建：把 index.html 的内联 CSS 与 ES 模块图打包进一个
 * poker-sng-offline.html，双击即可离线运行（无需任何 npm 依赖）。
 *
 * 用法：node scripts/build-offline.mjs
 *
 * 打包策略：按依赖顺序拼接 config/settlement/timer/audio/store/app 六个模块，
 * 去掉 import 与 export 关键字后放进单个普通 <script> 的 IIFE 中，兼容
 * file:// 与 WebView。本仓库所有 import 均为命名导入、export 均为行首内联导出，
 * 因此该转换是确定性的。
 */
import { readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const INPUT = join(ROOT, 'index.html');
const OUTPUT = join(ROOT, 'poker-sng-offline.html');

const MODULES = [
  'js/config.js',
  'js/settlement.js',
  'js/timer.js',
  'js/audio.js',
  'js/qrcode.js',
  'js/sync.js',
  'js/store.js',
  'js/app.js',
];
const CSS_FILE = 'css/style.css';

function read(rel) {
  const abs = join(ROOT, rel);
  if (!existsSync(abs)) throw new Error(`缺少文件：${rel}`);
  return readFileSync(abs, 'utf8');
}

function stripImportsExports(code) {
  return code
    .replace(/import\s*\{[\s\S]*?\}\s*from\s*['"][^'"]+['"]\s*;?/g, '')
    .replace(/^export\s+/gm, '');
}

function bundleJs() {
  return MODULES.map((rel) => {
    const code = read(rel);
    return `/* ==== ${rel} ==== */\n${stripImportsExports(code)}`;
  }).join('\n\n');
}

function main() {
  if (!existsSync(INPUT)) throw new Error('找不到 index.html');

  let html = readFileSync(INPUT, 'utf8');

  // 1) 内联 CSS
  const css = read(CSS_FILE);
  const cssLink = /<link rel="stylesheet" href="css\/style\.css"\s*\/>/;
  if (!cssLink.test(html)) throw new Error('index.html 中未找到 CSS 引用');
  html = html.replace(cssLink, () => `<style>\n${css}\n</style>`);

  // 2) 内联 JS 模块图
  const bundle = bundleJs();
  const scriptTag = /<script type="module" src="js\/app\.js"><\/script>/;
  if (!scriptTag.test(html)) throw new Error('index.html 中未找到 app.js 模块引用');
  html = html.replace(
    scriptTag,
    () => `<script>\n(function(){\n'use strict';\nwindow.__OFFLINE_SINGLE__ = true;\n${bundle}\n})();\n</script>`,
  );

  // 3) 单文件不需要外部 manifest（离线单文件独立运行）
  html = html.replace(/<link rel="manifest" href="manifest\.webmanifest"\s*\/>\s*/, '');

  // 4) 归一化换行，保证 Windows 下产物与断言稳定一致
  html = html.replace(/\r\n/g, '\n');

  writeFileSync(OUTPUT, html, 'utf8');

  const bytes = statSync(OUTPUT).size;
  const kb = (bytes / 1024).toFixed(1);
  console.log(`✓ 已生成 ${OUTPUT}`);
  console.log(`  大小：${bytes} 字节（${kb} KB）`);
  console.log(`  内联模块：${MODULES.join(', ')}`);
}

main();
