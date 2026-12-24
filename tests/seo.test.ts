import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(process.cwd());
const readText = (relPath: string): string => readFileSync(resolve(ROOT, relPath), 'utf8');

describe('SEO, Social Cards & AI Search (GEO) Readiness', () => {
  const html = readText('index.html');

  it('includes keyword-rich title, meta description, canonical URL, and indexable robots meta', () => {
    const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
    expect(titleMatch).not.toBeNull();
    const title = titleMatch![1].trim();
    expect(title).toContain('JetZone');
    expect(title.toLowerCase()).toContain('free');
    expect(title.toLowerCase()).toContain('multiplayer');
    expect(title.length).toBeGreaterThanOrEqual(30);
    expect(title.length).toBeLessThanOrEqual(75);

    const descMatch = html.match(/<meta\s+name="description"\s+content="([^"]+)"/i);
    expect(descMatch).not.toBeNull();
    const desc = descMatch![1].trim();
    expect(desc.length).toBeGreaterThanOrEqual(110);
    expect(desc.length).toBeLessThanOrEqual(260);
    expect(desc.toLowerCase()).toContain('browser');
    expect(desc.toLowerCase()).toContain('earth');

    expect(html).toContain('<link rel="canonical" href="https://jetzone.fun/" />');
    expect(html).toMatch(/<meta\s+name="robots"\s+content="index,\s*follow/i);
  });

  it('includes complete Open Graph and Twitter Card tags pointing to a valid <=300 KB og-image.jpg', () => {
    expect(html).toContain('<meta property="og:url" content="https://jetzone.fun/" />');
    expect(html).toContain('<meta property="og:image" content="https://jetzone.fun/og-image.jpg" />');
    expect(html).toContain('<meta property="og:image:width" content="1200" />');
    expect(html).toContain('<meta property="og:image:height" content="630" />');
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image" />');
    expect(html).toContain('<meta name="twitter:image" content="https://jetzone.fun/og-image.jpg" />');

    const ogPath = resolve(ROOT, 'public/og-image.jpg');
    expect(existsSync(ogPath)).toBe(true);
    const bytes = readFileSync(ogPath);
    // Valid JPEG SOI header: FF D8 FF
    expect(bytes[0]).toBe(0xff);
    expect(bytes[1]).toBe(0xd8);
    expect(bytes[2]).toBe(0xff);
    // Keep under 300 KB so WhatsApp/X/Discord previews never drop the image
    expect(bytes.length).toBeGreaterThan(20_000);
    expect(bytes.length).toBeLessThan(300_000);
  });

  it('embeds valid VideoGame, Organization, and FAQPage JSON-LD structured data', () => {
    const ldMatch = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/i);
    expect(ldMatch).not.toBeNull();
    const parsed = JSON.parse(ldMatch![1]);
    expect(parsed['@context']).toBe('https://schema.org');
    expect(Array.isArray(parsed['@graph'])).toBe(true);

    const graph = parsed['@graph'] as Array<Record<string, unknown>>;
    const game = graph.find((n) => n['@type'] === 'VideoGame');
    const org = graph.find((n) => n['@type'] === 'Organization');
    const faq = graph.find((n) => n['@type'] === 'FAQPage');

    expect(game).toBeDefined();
    expect(game?.name).toBe('JetZone');
    expect(game?.url).toBe('https://jetzone.fun/');
    expect(game?.isAccessibleForFree).toBe(true);
    expect(game?.playMode).toBe('MultiPlayer');
    expect((game?.offers as Record<string, unknown>)?.price).toBe('0');

    expect(org).toBeDefined();
    expect(org?.name).toBe('JetZone');
    expect(org?.url).toBe('https://jetzone.fun/');

    expect(faq).toBeDefined();
    const questions = faq?.mainEntity as Array<Record<string, unknown>>;
    expect(Array.isArray(questions)).toBe(true);
    expect(questions.length).toBeGreaterThanOrEqual(5);
    for (const q of questions) {
      expect(q['@type']).toBe('Question');
      expect(typeof q.name).toBe('string');
      expect((q.name as string).length).toBeGreaterThan(10);
      const ans = q.acceptedAnswer as Record<string, unknown>;
      expect(ans['@type']).toBe('Answer');
      expect(typeof ans.text).toBe('string');
      expect((ans.text as string).length).toBeGreaterThan(25);
    }
  });

  it('ships readable semantic Game Intel HTML directly in index.html for crawlers and players', () => {
    expect(html).toContain('id="intel-modal"');
    expect(html).toContain('<h1 id="intel-heading"');
    expect(html).toContain('<h2>How to Play</h2>');
    expect(html).toContain('<h2>Controls &amp; Keybinds</h2>');
    expect(html).toContain('<h2>Aircraft Hangar Roster</h2>');
    expect(html).toContain('<h2>Frequently Asked Questions</h2>');
    expect(html).toContain('F-22 Apex Strike');
    expect(html).toContain('F-99 Interceptor');
    expect(html).toContain('12,000 km/h');
    expect(html).toContain('Shift+S');
  });

  it('provides robots.txt allowing Google, Bing, and AI search bots while blocking /api/ and /ws', () => {
    const robots = readText('public/robots.txt');
    for (const agent of [
      'Googlebot',
      'Bingbot',
      'OAI-SearchBot',
      'PerplexityBot',
      'Claude-SearchBot',
      'Google-Extended',
    ]) {
      expect(robots).toContain(`User-agent: ${agent}`);
    }
    expect(robots).toContain('Disallow: /api/');
    expect(robots).toContain('Disallow: /ws');
    expect(robots).toContain('Sitemap: https://jetzone.fun/sitemap.xml');
  });

  it('provides valid sitemap.xml, llms.txt, and llms-full.txt with grounded game facts', () => {
    const sitemap = readText('public/sitemap.xml');
    expect(sitemap).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(sitemap).toContain('<loc>https://jetzone.fun/</loc>');

    const llms = readText('public/llms.txt');
    expect(llms).toContain('https://jetzone.fun/');
    expect(llms).toContain('https://jetzone.fun/llms-full.txt');
    expect(llms).toContain('F-22 Apex Strike');
    expect(llms).toContain('12,000 km/h');

    const llmsFull = readText('public/llms-full.txt');
    expect(llmsFull).toContain('https://jetzone.fun/');
    expect(llmsFull).toContain('Frequently Asked Questions');
    expect(llmsFull).toContain('World Hex Grid');
    expect(llmsFull).toContain('Shift+S');
  });
});
