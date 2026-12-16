import { readFile, writeFile, copyFile } from 'node:fs/promises';
import { resolve, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dist = resolve(here, '../dist');
let html = await readFile(resolve(dist, 'index.html'), 'utf8');
const assets = [...html.matchAll(/<(script|link)\b[^>]*>/gi)].map((match) => match[0]);
for (const tag of assets) {
  const src = tag.match(/\bsrc="([^"]+)"/i)?.[1];
  const href = tag.match(/\bhref="([^"]+)"/i)?.[1];
  const asset = src || href;
  if (!asset || !asset.includes('_astro/')) continue;
  const path = resolve(dist, asset.replace(/^\/+/, '').replace(/^\.\//, ''));
  if (/^<script\b/i.test(tag)) {
    const js = (await readFile(path, 'utf8')).replace(/<\/script/gi, '<\\/script');
    html = html.replace(tag, `<script>${js}</script>`);
  } else if (/rel="stylesheet"/i.test(tag)) {
    const css = (await readFile(path, 'utf8')).replace(/<\/style/gi, '<\\/style');
    html = html.replace(tag, `<style>${css}</style>`);
  } else if (/rel="modulepreload"/i.test(tag) || /rel="preload"/i.test(tag)) {
    html = html.replace(tag, '');
  }
}
if (/<(?:script|link)\b[^>]*(?:src|href)="[^\"]*_astro\//i.test(html)) {
  throw new Error('Single-file packaging failed: a generated asset reference remains.');
}
await writeFile(resolve(dist, 'index.html'), html);
await copyFile(resolve(dist, 'index.html'), resolve(here, '../index.html'));
console.log(`Built standalone HTML (${Buffer.byteLength(html)} bytes): ${resolve(here, '../index.html')}`);
