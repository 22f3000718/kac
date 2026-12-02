import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'vite';
import { describe, expect, it } from 'vitest';

// No AI and no network at runtime: nothing in the app's source, its dependencies or its production bundle may call
// the network or carry an Anthropic package. The browser side of this (stubbed fetch and XHR on every page, workers
// watched) is npm run check:network.

const NETWORK_API = /\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts\s*\(\s*['"`]https?:/;

function files(dir: string, ext: RegExp): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p, ext) : ext.test(f) ? [p] : [];
  });
}

describe('no network and no AI at runtime', () => {
  it('no source file uses a network API', () => {
    const hits = files('src', /\.ts$/).filter((f) => NETWORK_API.test(readFileSync(f, 'utf8')));
    const html = files('.', /^[a-z]+\.html$/).filter((f) => !f.includes('node_modules') && NETWORK_API.test(readFileSync(f, 'utf8')));
    expect([...hits, ...html]).toEqual([]);
  });

  it('no @anthropic-ai package in package.json or the lockfile', () => {
    expect(readFileSync('package.json', 'utf8')).not.toMatch(/anthropic/i);
    expect(readFileSync('package-lock.json', 'utf8')).not.toMatch(/@anthropic-ai/);
  });

  it('the production bundle has no Anthropic code and no network API', async () => {
    const out = join('node_modules', '.cache', 'kac-bundle-check');
    rmSync(out, { recursive: true, force: true });
    await build({ logLevel: 'silent', build: { outDir: out, emptyOutDir: true } });
    const all = files(out, /\.(js|html|css|json)$/);
    expect(all.filter((f) => f.endsWith('.js')).length).toBeGreaterThan(5);
    const anthropic = all.filter((f) => /anthropic/i.test(readFileSync(f, 'utf8')));
    const network = all.filter((f) => NETWORK_API.test(readFileSync(f, 'utf8')));
    console.log(`bundle: ${all.length} files scanned; Anthropic references ${anthropic.length}, network APIs ${network.length}`);
    expect(anthropic).toEqual([]);
    expect(network).toEqual([]);
    rmSync(out, { recursive: true, force: true });
  });
});
