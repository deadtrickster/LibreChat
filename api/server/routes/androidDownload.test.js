/**
 * The Android download hands out exactly two files from ANDROID_APK_DIR, with no login, and is
 * absent when the directory is not configured.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const request = require('supertest');
const androidDownload = require('./androidDownload');

const APK_BYTES = Buffer.from('PK\u0003\u0004 not really an apk');
const SHA = crypto.createHash('sha256').update(APK_BYTES).digest('hex');

function createApp() {
  const app = express();
  app.use('/download/android', androidDownload);
  app.get('/.well-known/assetlinks.json', androidDownload.assetLinks);
  app.use((req, res) => res.status(200).send('spa'));
  return app;
}

/** Collects a binary body as a Buffer. */
function binary(res, done) {
  const chunks = [];
  res.on('data', (c) => chunks.push(c));
  res.on('end', () => done(null, Buffer.concat(chunks)));
}

let dir;
let outside;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apk-dir-'));
  outside = fs.mkdtempSync(path.join(os.tmpdir(), 'apk-outside-'));
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret');
});

afterEach(() => {
  delete process.env.ANDROID_APK_DIR;
  delete process.env.DOMAIN_CLIENT;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

function publish() {
  fs.writeFileSync(path.join(dir, 'letichat.apk'), APK_BYTES);
  fs.writeFileSync(
    path.join(dir, 'version.json'),
    JSON.stringify({
      versionCode: 3,
      versionName: '0.3.0',
      sha256: SHA,
      apk: 'letichat.apk',
      minSdk: 29,
    }),
  );
  process.env.ANDROID_APK_DIR = dir;
}

describe('/download/android', () => {
  it('answers 404 on every path while ANDROID_APK_DIR is unset', async () => {
    const app = createApp();
    for (const p of ['', '/', '/letichat.apk', '/version.json']) {
      const res = await request(app).get(`/download/android${p}`);
      expect(res.statusCode).toBe(404);
    }
    expect(androidDownload.androidAppAvailable()).toBe(false);
  });

  it('answers 404 while the directory has no APK in it', async () => {
    process.env.ANDROID_APK_DIR = dir;
    const app = createApp();
    expect((await request(app).get('/download/android/letichat.apk')).statusCode).toBe(404);
    expect((await request(app).get('/download/android')).statusCode).toBe(404);
    expect(androidDownload.androidAppAvailable()).toBe(false);
  });

  it('serves the APK as a download with its own bytes', async () => {
    publish();
    const res = await request(createApp())
      .get('/download/android/letichat.apk')
      .buffer(true)
      .parse(binary);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/vnd.android.package-archive');
    expect(res.headers['content-disposition']).toBe('attachment; filename="letichat.apk"');
    expect(res.headers['cache-control']).toBe('no-cache');
    expect(crypto.createHash('sha256').update(res.body).digest('hex')).toBe(SHA);
    expect(androidDownload.androidAppAvailable()).toBe(true);
  });

  it('serves version.json uncached, as the app reads it', async () => {
    publish();
    const res = await request(createApp()).get('/download/android/version.json');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.headers['cache-control']).toBe('no-cache');
    expect(res.body).toEqual({
      versionCode: 3,
      versionName: '0.3.0',
      sha256: SHA,
      apk: 'letichat.apk',
      minSdk: 29,
    });
  });

  it('shows a page with the version, the hash and the link', async () => {
    publish();
    const res = await request(createApp()).get('/download/android');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/html/);
    expect(res.text).toContain('0.3.0');
    expect(res.text).toContain(SHA);
    expect(res.text).toContain('href="/download/android/letichat.apk"');
  });

  it('styles the page for both schemes, wraps the hash and links back to the chats', async () => {
    publish();
    const res = await request(createApp()).get('/download/android');
    expect(res.text).toContain('<style>');
    expect(res.text).toContain('prefers-color-scheme: dark');
    expect(res.text).toMatch(/code \{[^}]*overflow-wrap: anywhere/);
    expect(res.text).toContain('href="/c/new"');
    expect(res.text).toContain('/assets/letichat-mark.svg');
  });

  it('carries a QR code of its own address', async () => {
    publish();
    process.env.DOMAIN_CLIENT = 'https://chat.example.test/';
    const res = await request(createApp()).get('/download/android');
    expect(res.text).toMatch(/<svg[^>]*>.*<\/svg>/s);
    expect(res.text).toContain('QR code of this page');
  });

  it('escapes what version.json says on the page', async () => {
    publish();
    fs.writeFileSync(
      path.join(dir, 'version.json'),
      JSON.stringify({ versionName: '<script>x</script>', sha256: '"><img>' }),
    );
    const res = await request(createApp()).get('/download/android');
    expect(res.text).not.toContain('<script>x');
    expect(res.text).not.toContain('"><img>');
  });

  it('serves assetlinks.json from beside the APK, and 404 without one', async () => {
    publish();
    const app = createApp();
    expect((await request(app).get('/.well-known/assetlinks.json')).statusCode).toBe(404);
    const links = [{ relation: ['delegate_permission/common.handle_all_urls'], target: {} }];
    fs.writeFileSync(path.join(dir, 'assetlinks.json'), JSON.stringify(links));
    const res = await request(app).get('/.well-known/assetlinks.json');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.body).toEqual(links);
    delete process.env.ANDROID_APK_DIR;
    expect((await request(app).get('/.well-known/assetlinks.json')).statusCode).toBe(404);
  });

  it('serves no other name, inside the directory or out of it', async () => {
    publish();
    fs.writeFileSync(path.join(dir, 'other.apk'), 'other');
    const app = createApp();
    const outsideName = path.basename(outside);
    const paths = [
      '/other.apk',
      `/../${outsideName}/secret.txt`,
      `/%2e%2e/${outsideName}/secret.txt`,
      `/..%2f${outsideName}%2fsecret.txt`,
      '/letichat.apk/../other.apk',
      '/%2e%2e%2fother.apk',
    ];
    for (const p of paths) {
      const res = await request(app).get(`/download/android${p}`).buffer(true).parse(binary);
      const body = res.body.toString();
      expect(body).not.toContain('secret');
      expect(body).not.toBe('other');
      if (body !== 'spa') {
        expect(res.statusCode).toBe(404);
      }
    }
  });
});
