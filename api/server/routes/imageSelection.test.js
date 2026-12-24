/**
 * Image selection over its route (S4, S5): masks and a picture's first version are stored per
 * (user, conversation), a region replace makes the next version through the image editor with
 * every pixel outside the region kept, a stale base or a bad ref is refused, and an editor that
 * cannot be reached leaves a failure the picture can retry.
 */
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const sharp = require('sharp');
const { MongoMemoryServer } = require('mongodb-memory-server');

const { createModels } = require('@librechat/data-schemas');
createModels(mongoose);

jest.mock('~/server/middleware/requireJwtAuth', () => (req, res, next) => {
  const id = req.headers['x-test-user'];
  if (!id) {
    return res.status(401).json({ message: 'Unauthorized' });
  }
  req.user = { id, _id: id };
  next();
});

jest.mock('~/server/services/Collab', () => ({
  ...jest.requireActual('~/server/services/Collab'),
  enabled: jest.fn(() => true),
  listMembers: jest.fn(async () => []),
}));

const Collab = require('~/server/services/Collab');
const ImageSelection = require('~/server/services/Selection/image');
const { compositeThroughMask, grow } = require('~/server/services/Selection/image/composite');
const {
  createImageEditor,
  ImageEditorError,
  answeredId,
} = require('~/server/services/Selection/image/editor');
const imageSelection = require('./imageSelection');

const ALEX = new mongoose.Types.ObjectId().toString();
const SAM = new mongoose.Types.ObjectId().toString();
const CONVO = '1a2b3c4d-0000-4000-8000-000000000044';
const KEY = 'image:file-street';
const W = 64;
const H = 48;
/** The car's box; the mask covers it. */
const CAR = { x: 20, y: 24, w: 16, h: 10 };

let mongo;
let app;
let parentPng;
let maskPng;

async function streetPng() {
  const raw = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 3;
      raw[p] = (x * 4) & 0xff;
      raw[p + 1] = (y * 5) & 0xff;
      raw[p + 2] = (x * y) & 0xff;
    }
  }
  return sharp(raw, { raw: { width: W, height: H, channels: 3 } })
    .png()
    .toBuffer();
}

async function carMaskPng() {
  const raw = Buffer.alloc(W * H);
  for (let y = CAR.y; y < CAR.y + CAR.h; y++) {
    raw.fill(255, y * W + CAR.x, y * W + CAR.x + CAR.w);
  }
  return sharp(raw, { raw: { width: W, height: H, channels: 1 } })
    .png()
    .toBuffer();
}

/** A fixed picture, as a mock editor answers every edit: a magenta square of another size. */
const bicycle = () =>
  sharp({ create: { width: 32, height: 32, channels: 3, background: '#ff00ff' } })
    .jpeg()
    .toBuffer();

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  app = express();
  app.use(express.json());
  app.use('/api/image-selection', imageSelection);
  parentPng = await streetPng();
  maskPng = await carMaskPng();
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  jest.restoreAllMocks();
  await mongoose.connection.db.collection(ImageSelection.BLOBS).deleteMany({});
  await mongoose.connection.db.collection(ImageSelection.VERSIONS).deleteMany({});
  await mongoose.models.Conversation.deleteMany({});
  await mongoose.models.Conversation.create({
    conversationId: CONVO,
    user: ALEX,
    endpoint: 'openAI',
    title: 'street',
  });
});

const base = `/api/image-selection/${CONVO}`;
const as = (user) => ({
  put: (png, query) =>
    request(app)
      .post(`${base}/blobs`)
      .query(query)
      .set('x-test-user', user)
      .set('Content-Type', 'image/png')
      .send(png),
  blob: (sha) =>
    request(app)
      .get(`${base}/blobs/${sha}`)
      .set('x-test-user', user)
      .buffer(true)
      .parse((res, done) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      }),
  versions: () => request(app).get(`${base}/versions`).set('x-test-user', user),
  apply: (body) => request(app).post(`${base}/apply`).set('x-test-user', user).send(body),
});

async function stored() {
  const picture = await as(ALEX).put(parentPng, { kind: 'image', key: KEY });
  const mask = await as(ALEX).put(maskPng, {
    kind: 'mask',
    meta: JSON.stringify({ bbox: [20, 24, 16, 10], areaPct: 5.2, colours: [], how: 'lasso' }),
  });
  return { picture: picture.body, mask: mask.body };
}

const replace = (maskSha, base_version = 1, instruction = 'replace with a bicycle') => ({
  ref: {
    type: 'image',
    container: { artifact: KEY },
    version: base_version,
    path: `region/${maskSha}`,
  },
  base_version,
  op: 'replace',
  args: { instruction },
});

function useEditor(impl) {
  const calls = [];
  jest.spyOn(ImageSelection, 'createImageEditor').mockImplementation(() => ({
    replace: async (input) => {
      calls.push(input);
      return impl(input);
    },
  }));
  return calls;
}

async function rgbOf(png) {
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  return { data, channels: info.channels, width: info.width, height: info.height };
}

test('a picture stored under a key is its version 1, and stays so', async () => {
  const { picture } = await stored();
  expect(picture).toEqual({ sha: expect.stringMatching(/^[0-9a-f]{64}$/), w: W, h: H });
  const other = await as(ALEX).put(await bicycle().then((b) => sharp(b).png().toBuffer()), {
    kind: 'image',
    key: KEY,
  });
  expect(other.status).toBe(200);
  const versions = (await as(ALEX).versions()).body;
  expect(versions[KEY].versions).toEqual([
    { version: 1, sha: picture.sha, w: W, h: H, createdAt: expect.any(String) },
  ]);
  const back = await as(ALEX).blob(picture.sha);
  expect(back.headers['content-type']).toBe('image/png');
  expect(Buffer.compare(back.body, parentPng)).toBe(0);
});

test('a malformed upload is refused, and a stranger sees nothing', async () => {
  expect((await as(ALEX).put(Buffer.from('not a png'), { kind: 'mask' })).status).toBe(400);
  expect((await as(ALEX).put(maskPng, { kind: 'other' })).status).toBe(400);
  expect((await as(ALEX).put(maskPng, { kind: 'mask', meta: '{' })).status).toBe(400);
  expect((await as(ALEX).put(maskPng, { kind: 'image', key: '../x' })).status).toBe(400);
  const { mask } = await stored();
  expect((await as(SAM).blob(mask.sha)).status).toBe(404);
  expect((await as(SAM).versions()).status).toBe(404);
  expect((await as(SAM).apply(replace(mask.sha))).status).toBe(404);
});

test('a replace makes v2: the edit inside the region, every other pixel the parent', async () => {
  const { picture, mask } = await stored();
  const calls = useEditor(async () => ({
    png: await bicycle(),
    parentId: 'img-p1',
    editorId: 'img-e1',
  }));
  const heard = [];
  const off = Collab.subscribe(CONVO, (event) => heard.push(event));
  let res;
  try {
    res = await as(ALEX).apply(replace(mask.sha));
  } finally {
    off();
  }
  expect(res.status).toBe(200);
  expect(calls).toHaveLength(1);
  expect(Buffer.compare(calls[0].image, parentPng)).toBe(0);
  expect(Buffer.compare(calls[0].mask, maskPng)).toBe(0);
  expect(calls[0].instruction).toBe('replace with a bicycle');
  expect(res.body.changed).toEqual([`region/${mask.sha}`]);
  expect(res.body.version).toMatchObject({
    version: 2,
    parent: 1,
    mask: mask.sha,
    instruction: 'replace with a bicycle',
    w: W,
    h: H,
  });
  expect(res.body.versions.map((v) => v.version)).toEqual([1, 2]);
  expect(heard).toHaveLength(1);
  expect(heard[0]).toMatchObject({ type: 'image_version', userId: ALEX, key: KEY, version: 2 });

  const v2 = (await as(ALEX).blob(res.body.version.sha)).body;
  const before = await rgbOf(parentPng);
  const after = await rgbOf(v2);
  expect([after.width, after.height, after.channels]).toEqual([W, H, 3]);
  const grownBy = 8;
  let outside = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 3;
      const near =
        x >= CAR.x - grownBy &&
        x < CAR.x + CAR.w + grownBy &&
        y >= CAR.y - grownBy &&
        y < CAR.y + CAR.h + grownBy;
      if (!near) {
        outside++;
        expect([after.data[p], after.data[p + 1], after.data[p + 2]]).toEqual([
          before.data[p],
          before.data[p + 1],
          before.data[p + 2],
        ]);
      }
    }
  }
  expect(outside).toBeGreaterThan(W * H * 0.5);
  const centre = ((CAR.y + 5) * W + CAR.x + 8) * 3;
  expect(after.data[centre]).toBeGreaterThan(240);
  expect(after.data[centre + 1]).toBeLessThan(20);
  expect(picture.sha).not.toBe(res.body.version.sha);

  /* The next edit starts from v2 and reuses the editor's id for it. */
  const again = await as(ALEX).apply(replace(mask.sha, 2, 'make it blue'));
  expect(again.status).toBe(200);
  expect(again.body.version.version).toBe(3);
  expect(calls[1].imageId).toBe('img-e1');
});

test('a stale base version, a bad ref and a foreign op are refused, by name', async () => {
  const { mask } = await stored();
  useEditor(async () => ({ png: await bicycle(), parentId: 'img-p1' }));
  const stale = await as(ALEX).apply(replace(mask.sha, 3));
  expect(stale.status).toBe(409);
  expect(stale.body.error).toBe('the picture is at v1, not v3');
  const notRegion = await as(ALEX).apply({
    ...replace(mask.sha),
    ref: { ...replace(mask.sha).ref, path: 'node/B' },
  });
  expect(notRegion.status).toBe(400);
  const relabel = await as(ALEX).apply({ ...replace(mask.sha), op: 'relabel' });
  expect(relabel.status).toBe(400);
  expect(relabel.body.error).toBe('image does not accept op relabel; it accepts replace');
  const noText = await as(ALEX).apply(replace(mask.sha, 1, '  '));
  expect(noText.status).toBe(400);
  const unknownMask = await as(ALEX).apply(replace('f'.repeat(64)));
  expect(unknownMask.status).toBe(409);
  const noPicture = await as(ALEX).apply({
    ...replace(mask.sha),
    ref: { ...replace(mask.sha).ref, container: { artifact: 'image:other' } },
  });
  expect(noPicture.status).toBe(409);
});

test('an unreachable editor keeps the selection and leaves a failure to retry', async () => {
  const { mask } = await stored();
  useEditor(async () => {
    throw new ImageEditorError('the image editor is unreachable', { unreachable: true });
  });
  const down = await as(ALEX).apply(replace(mask.sha));
  expect(down.status).toBe(502);
  expect(down.body).toEqual({ error: 'the image editor is unreachable', editor: 'unreachable' });
  const listed = (await as(ALEX).versions()).body[KEY];
  expect(listed.versions).toHaveLength(1);
  expect(listed.failed).toMatchObject({
    path: `region/${mask.sha}`,
    base_version: 1,
    instruction: 'replace with a bicycle',
    error: 'the image editor is unreachable',
    unreachable: true,
  });

  jest.restoreAllMocks();
  useEditor(async () => ({ png: await bicycle(), parentId: 'img-p1' }));
  const retried = await as(ALEX).apply(replace(mask.sha));
  expect(retried.status).toBe(200);
  const after = (await as(ALEX).versions()).body[KEY];
  expect(after.versions).toHaveLength(2);
  expect(after.failed).toBeUndefined();
});

describe('the MCP image editor', () => {
  it('uploads the parent and the mask, then edits through the mask', async () => {
    const png = await bicycle();
    const call = jest.fn(async (tool) => {
      if (tool === 'image_upload') {
        const n = call.mock.calls.filter(([t]) => t === 'image_upload').length;
        return [`Uploaded as image id img-up${n} (64x48). It is already shown to the user.`];
      }
      return [
        `Edited img-up1 (v1) -> img-ed1 (v2). Undo is the parent id. {"image_id": "img-ed1", "parent": "img-up1"}`,
        {
          content: [
            {
              type: 'image_url',
              image_url: { url: `data:image/jpeg;base64,${png.toString('base64')}` },
            },
          ],
        },
      ];
    });
    const editor = createImageEditor({ call });
    const out = await editor.replace({ image: parentPng, mask: maskPng, instruction: 'bike' });
    expect(call.mock.calls.map(([tool]) => tool)).toEqual([
      'image_upload',
      'image_upload',
      'image_edit',
    ]);
    expect(call.mock.calls[0][1].url).toBe(`data:image/png;base64,${parentPng.toString('base64')}`);
    expect(call.mock.calls[2][1]).toEqual({
      image_id: 'img-up1',
      instruction: 'bike',
      mask: 'img-up2',
    });
    expect(Buffer.compare(out.png, png)).toBe(0);
    expect(out).toMatchObject({ parentId: 'img-up1', editorId: 'img-ed1' });
  });

  it('turns a failed call into "unreachable" and a picture-less answer into a refusal', async () => {
    const down = createImageEditor({
      call: async () => {
        throw new Error('connect ECONNREFUSED');
      },
    });
    await expect(
      down.replace({ image: parentPng, mask: maskPng, instruction: 'x' }),
    ).rejects.toMatchObject({
      message: 'the image editor is unreachable',
      unreachable: true,
    });
    const refuses = createImageEditor({
      call: async (tool) =>
        tool === 'image_upload' ? ['Uploaded as image id img-a1.'] : ['Edit failed: out of memory'],
    });
    await expect(
      refuses.replace({ image: parentPng, mask: maskPng, instruction: 'x' }),
    ).rejects.toMatchObject({
      message: 'the image editor did not return a picture: Edit failed: out of memory',
      unreachable: false,
    });
  });

  it('reads the ids the real and the mock editors answer with', () => {
    expect(answeredId('Uploaded as image id img-d18879b1 (1024x1024). It is already shown')).toBe(
      'img-d18879b1',
    );
    expect(
      answeredId('Edited img-a (v1) -> img-b (v2). {"image_id": "img-b", "parent": "img-a"}', true),
    ).toBe('img-b');
    expect(answeredId('Edited img-e2e-upl1 to img-e2e-edit1: bike.', true)).toBe('img-e2e-edit1');
    expect(answeredId('nothing here')).toBeNull();
  });
});

describe('compositing', () => {
  it('grows a mask by a square neighbourhood', () => {
    const mask = new Uint8Array(7 * 7);
    mask[3 * 7 + 3] = 1;
    const grown = grow(mask, 7, 7, 2);
    expect(grown.reduce((n, v) => n + v, 0)).toBe(25);
    expect(grown[1 * 7 + 1]).toBe(1);
    expect(grown[0]).toBe(0);
  });

  it('keeps an RGBA parent RGBA, and an empty mask returns the parent pixels', async () => {
    const rgba = await sharp(parentPng).ensureAlpha(0.5).png().toBuffer();
    const empty = await sharp({ create: { width: W, height: H, channels: 3, background: '#000' } })
      .png()
      .toBuffer();
    const out = await compositeThroughMask({ parent: rgba, edited: await bicycle(), mask: empty });
    expect(out.inside).toBe(0);
    const a = await rgbOf(rgba);
    const b = await rgbOf(out.png);
    expect(b.channels).toBe(4);
    expect(Buffer.compare(a.data, b.data)).toBe(0);
  });
});

describe("a person's own edit from the toolbar", () => {
  const save = (user, png, query) =>
    request(app)
      .post(`${base}/versions`)
      .query(query)
      .set('x-test-user', user)
      .set('Content-Type', 'image/png')
      .send(png);
  const rotated = () => sharp(parentPng).rotate(90).png().toBuffer();

  it('stores the edit as the next version, marked as the person', async () => {
    const { picture } = await stored();
    const png = await rotated();
    const res = await save(ALEX, png, { key: KEY, base_version: 1, edit: 'rotate, 2 pen' });
    expect(res.status).toBe(200);
    expect(res.body.version).toEqual({
      version: 2,
      sha: expect.stringMatching(/^[0-9a-f]{64}$/),
      w: H,
      h: W,
      parent: 1,
      by: 'person',
      edit: 'rotate, 2 pen',
      createdAt: expect.any(String),
    });
    const versions = (await as(ALEX).versions()).body[KEY].versions;
    expect(versions.map((v) => v.version)).toEqual([1, 2]);
    expect(versions[0].sha).toBe(picture.sha);
    const back = await as(ALEX).blob(res.body.version.sha);
    expect(Buffer.compare(back.body, png)).toBe(0);
  });

  it('refuses a stale base, an unstored picture, a bad key and a stranger', async () => {
    expect((await save(ALEX, parentPng, { key: KEY, base_version: 1 })).status).toBe(409);
    await stored();
    const png = await rotated();
    expect((await save(ALEX, png, { key: KEY, base_version: 1 })).status).toBe(200);
    const stale = await save(ALEX, png, { key: KEY, base_version: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toBe('the picture is at v2, not v1');
    expect((await save(ALEX, png, { key: '../x', base_version: 2 })).status).toBe(400);
    expect((await save(ALEX, Buffer.from('nope'), { key: KEY, base_version: 2 })).status).toBe(400);
    expect((await save(SAM, png, { key: KEY, base_version: 2 })).status).toBe(404);
  });

  it('publishes the new version to the conversation', async () => {
    await stored();
    const publish = jest.spyOn(Collab, 'publish').mockImplementation(() => undefined);
    await save(ALEX, await rotated(), { key: KEY, base_version: 1, edit: 'rotate' });
    expect(publish).toHaveBeenCalledWith(CONVO, {
      type: 'image_version',
      userId: ALEX,
      key: KEY,
      version: 2,
    });
  });
});

describe('proposals: a model edit offered instead of applied', () => {
  const answer = (user, id, verb, key = KEY) =>
    request(app).post(`${base}/proposals/${id}/${verb}`).set('x-test-user', user).send({ key });
  const propose = async () => {
    const { mask } = await stored();
    return ImageSelection.applyReplace({
      userId: ALEX,
      conversationId: CONVO,
      ref: replace(mask.sha).ref,
      base_version: 1,
      instruction: 'replace with a bicycle',
      editor: {
        replace: async () => ({ png: await bicycle(), parentId: 'img-1', editorId: 'img-2' }),
      },
      propose: true,
    });
  };

  it('stores the edit as a proposal on v1, and the picture stays at v1', async () => {
    const result = await propose();
    expect(result.proposal).toMatchObject({ id: 'p1', base_version: 1, state: 'proposed' });
    const history = (await as(ALEX).versions()).body[KEY];
    expect(history.versions.map((v) => v.version)).toEqual([1]);
    expect(history.proposals).toEqual([expect.objectContaining({ id: 'p1', state: 'proposed' })]);
    expect((await as(ALEX).blob(result.proposal.sha)).status).toBe(200);
  });

  it('accept makes it v2 once; reject keeps v1; a stranger gets nothing', async () => {
    const { proposal } = await propose();
    expect((await answer(SAM, 'p1', 'accept')).status).toBe(404);
    const accepted = await answer(ALEX, 'p1', 'accept');
    expect(accepted.status).toBe(200);
    expect(accepted.body.version).toMatchObject({
      version: 2,
      parent: 1,
      sha: proposal.sha,
      proposal: 'p1',
    });
    const again = await answer(ALEX, 'p1', 'accept');
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('proposal p1 is already accepted');
    expect((await answer(ALEX, 'p9', 'reject')).status).toBe(404);
  });

  it('reject leaves the picture at v1 and marks the proposal', async () => {
    await propose();
    const res = await answer(ALEX, 'p1', 'reject');
    expect(res.body).toEqual({ key: KEY, id: 'p1', state: 'rejected' });
    const history = (await as(ALEX).versions()).body[KEY];
    expect(history.versions).toHaveLength(1);
    expect(history.proposals[0].state).toBe('rejected');
  });

  it('a picture that moved since the proposal refuses the accept, naming both versions', async () => {
    await propose();
    const png = await sharp(parentPng).rotate(90).png().toBuffer();
    await request(app)
      .post(`${base}/versions`)
      .query({ key: KEY, base_version: 1, edit: 'rotate' })
      .set('x-test-user', ALEX)
      .set('Content-Type', 'image/png')
      .send(png);
    const res = await answer(ALEX, 'p1', 'accept');
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('the picture is at v2; proposal p1 was made on v1');
  });
});
