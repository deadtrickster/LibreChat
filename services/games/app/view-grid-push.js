/* Grid push in 3D: a dinosaur pushes eggs into nests.
 *
 * The scene and its WebGL context outlive a draw. The shell empties the board
 * on every result, so the renderer keeps its root, re-attaches it, and only
 * animates what moved. The rules stay on the server: a tap asks the host to run
 * a move and the board changes when the answer arrives. Without WebGL the same
 * state is drawn flat.
 */
renderers['grid-push'] = (function () {
  var STEP = { up: [-1, 0], down: [1, 0], left: [0, -1], right: [0, 1] };
  var FACE = { up: 0, left: Math.PI / 2, down: Math.PI, right: -Math.PI / 2 };
  var G = null;

  // Phones get the cheap tier: pixel ratio capped at 2, no shadows, fewer
  // segments, 30 fps. Everything else gets shadows and 60 fps.
  function tierOf() {
    var coarse = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
    var short = Math.min(screen.width || 9999, screen.height || 9999) < 600;
    return coarse && short ? 'phone' : 'other';
  }

  function isDark() {
    var cs = document.documentElement.style.colorScheme;
    if (cs === 'dark' || cs === 'light') {
      return cs === 'dark';
    }
    return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  }

  var SKY = {
    light: { sky: 0xbfe4ef, ground: 0x93c27a, hemiSky: 0xeef8ff, hemiGround: 0x8a6d4a, hemi: 1.5, sun: 0xfff0d2, sunI: 2.6 },
    dark: { sky: 0x26365a, ground: 0x3d5e4a, hemiSky: 0x9aa6dd, hemiGround: 0x3a2e44, hemi: 1.3, sun: 0xffc690, sunI: 2.0 },
  };

  // A tiny deterministic noise per cell, so rocks keep their shape between
  // draws and between devices.
  function hash(r, c, k) {
    var x = Math.sin(r * 127.1 + c * 311.7 + k * 74.7) * 43758.5453;
    return x - Math.floor(x);
  }

  function css() {
    if (document.getElementById('gp3-style')) {
      return;
    }
    var st = document.createElement('style');
    st.id = 'gp3-style';
    st.textContent = [
      '.gp3{display:flex;flex-direction:column;gap:10px;width:100%;flex:1 1 100%;min-width:0}',
      '.gp3-stage{position:relative;width:100%;border-radius:14px;overflow:hidden;background:#bfe4ef}',
      '.gp3-stage canvas{display:block;width:100%;height:100%;touch-action:none;outline:none}',
      '.gp3-hud{position:absolute;left:8px;top:8px;display:flex;flex-wrap:wrap;gap:6px;pointer-events:none}',
      '.gp3-chip{font:600 13px/1.2 system-ui,sans-serif;padding:5px 9px;border-radius:999px;background:rgba(255,255,255,.86);color:#203040;box-shadow:0 1px 3px rgba(0,0,0,.18)}',
      '.gp3-chip.ok{background:#2f9e5b;color:#fff}',
      '.gp3-banner{position:absolute;left:50%;bottom:12px;transform:translateX(-50%);display:flex;flex-direction:column;align-items:center;gap:8px;padding:12px 16px;border-radius:14px;background:rgba(255,255,255,.94);color:#203040;box-shadow:0 4px 16px rgba(0,0,0,.25);max-width:calc(100% - 24px);text-align:center}',
      '.gp3-banner[hidden]{display:none}',
      '.gp3-banner b{font-size:17px}',
      '.gp3-banner span{white-space:nowrap}',
      '@media (max-width:520px){.gp3-banner{padding:8px 12px;gap:6px;bottom:8px}.gp3-banner b{font-size:15px}.gp3-banner span,.gp3-banner table{font-size:12px}}',
      '.gp3-banner table{border-collapse:collapse;font-size:13px}',
      '.gp3-banner td{padding:2px 8px;text-align:right}',
      '.gp3-banner td:first-child{text-align:left}',
      '.gp3-pad{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}',
      '.gp3-tools{display:flex;gap:8px;flex-wrap:wrap}',
      '.gp3 button{font:600 15px/1 system-ui,sans-serif;min-width:48px;min-height:48px;padding:0 14px;border-radius:12px;border:1px solid color-mix(in srgb,CanvasText 25%,transparent);background:color-mix(in srgb,CanvasText 7%,Canvas);color:CanvasText;touch-action:manipulation;cursor:pointer}',
      '.gp3 button:active{transform:translateY(1px)}',
      '.gp3 button[disabled]{opacity:.45}',
      '.gp3 button.go{background:#2f9e5b;color:#fff;border-color:#2f9e5b}',
      '.gp3-dpad{margin-left:auto;display:grid;grid-template-columns:repeat(3,56px);grid-template-rows:repeat(2,56px);gap:6px}',
      '.gp3-dpad button{padding:0;font-size:24px;min-width:56px;min-height:56px}',
      '.gp3-dpad .u{grid-column:2;grid-row:1}',
      '.gp3-dpad .l{grid-column:1;grid-row:2}',
      '.gp3-dpad .d{grid-column:2;grid-row:2}',
      '.gp3-dpad .r{grid-column:3;grid-row:2}',
    ].join('\n');
    document.head.appendChild(st);
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) {
      n.className = cls;
    }
    if (text !== undefined) {
      n.textContent = text;
    }
    return n;
  }

  function count(n, one, many) {
    return (n || 0) + ' ' + (n === 1 ? one : many);
  }

  function clock(ms) {
    if (typeof ms !== 'number' || ms < 0) {
      return '';
    }
    var s = Math.round(ms / 1000);
    return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2);
  }

  // ------------------------------------------------------------------ models

  function mat(color, opts) {
    var o = { color: color, roughness: 0.75, metalness: 0 };
    for (var k in opts || {}) {
      o[k] = opts[k];
    }
    return new THREE.MeshStandardMaterial(o);
  }

  function mesh(geo, material, x, y, z, shadow) {
    var m = new THREE.Mesh(geo, material);
    m.position.set(x || 0, y || 0, z || 0);
    if (shadow) {
      m.castShadow = true;
    }
    return m;
  }

  // The dinosaur: a round teal body, a big head with big eyes, yellow back
  // plates and a thick tail. Origin at the feet, facing -z.
  function makeDino(q) {
    var g = new THREE.Group();
    var seg = q.seg;
    var teal = mat(0x2fb3a1, { roughness: 0.55 });
    var deep = mat(0x1f8a7c, { roughness: 0.6 });
    var cream = mat(0xf5e6b8, { roughness: 0.7 });
    var plate = mat(0xffbe3b, { roughness: 0.5 });
    var white = mat(0xffffff, { roughness: 0.25 });
    var ink = mat(0x1b1d2a, { roughness: 0.2 });
    var pink = mat(0xff9db0, { roughness: 0.6 });
    var sph = function (r) {
      return new THREE.SphereGeometry(r, seg, Math.max(6, seg - 4));
    };

    var bodyPivot = new THREE.Group();
    g.add(bodyPivot);
    var body = mesh(sph(0.3), teal, 0, 0.46, 0.02, true);
    body.scale.set(1, 1.02, 1.15);
    bodyPivot.add(body);
    var belly = mesh(sph(0.24), cream, 0, 0.43, -0.16);
    belly.scale.set(0.86, 0.95, 0.55);
    bodyPivot.add(belly);

    var head = new THREE.Group();
    head.position.set(0, 0.86, -0.2);
    head.scale.setScalar(1.18);
    bodyPivot.add(head);
    head.add(mesh(sph(0.23), teal, 0, 0, 0, true));
    var snout = mesh(sph(0.16), teal, 0, -0.07, -0.17, true);
    snout.scale.set(1.12, 0.8, 1);
    head.add(snout);
    var mouth = mesh(sph(0.15), cream, 0, -0.12, -0.15);
    mouth.scale.set(1.0, 0.45, 0.95);
    head.add(mouth);
    for (var side = -1; side <= 1; side += 2) {
      head.add(mesh(sph(0.088), white, side * 0.11, 0.07, -0.16));
      head.add(mesh(sph(0.05), ink, side * 0.118, 0.075, -0.232));
      head.add(mesh(sph(0.017), white, side * 0.108 + 0.014, 0.098, -0.274));
      var cheek = mesh(sph(0.05), pink, side * 0.16, -0.05, -0.16);
      cheek.scale.set(1, 0.6, 0.5);
      head.add(cheek);
      head.add(mesh(sph(0.02), deep, side * 0.05, -0.02, -0.33));
    }

    // Back plates, from the crown down to the tail.
    var plates = [
      [0, 1.08, -0.16, 0.07],
      [0, 0.8, 0.02, 0.1],
      [0, 0.74, 0.16, 0.11],
      [0, 0.64, 0.28, 0.09],
      [0, 0.5, 0.38, 0.07],
    ];
    for (var i = 0; i < plates.length; i++) {
      var pl = plates[i];
      var cone = mesh(new THREE.ConeGeometry(pl[3], pl[3] * 2.1, 4), plate, pl[0], pl[1], pl[2], true);
      cone.rotation.x = -0.25 + i * 0.12;
      bodyPivot.add(cone);
    }

    var tail = new THREE.Group();
    tail.position.set(0, 0.38, 0.3);
    var t1 = mesh(new THREE.ConeGeometry(0.19, 0.5, seg), teal, 0, -0.06, 0.2, true);
    t1.rotation.x = Math.PI / 2 + 0.3;
    tail.add(t1);
    bodyPivot.add(tail);

    var arms = [];
    for (var a = -1; a <= 1; a += 2) {
      var arm = new THREE.Group();
      arm.position.set(a * 0.22, 0.56, -0.16);
      var limb = mesh(new THREE.CapsuleGeometry(0.045, 0.14, 3, seg), teal, 0, -0.06, -0.04, true);
      limb.rotation.x = -0.9;
      arm.add(limb);
      bodyPivot.add(arm);
      arms.push(arm);
    }

    var legs = [];
    for (var l = -1; l <= 1; l += 2) {
      var leg = new THREE.Group();
      leg.position.set(l * 0.15, 0.26, 0.04);
      leg.add(mesh(new THREE.CylinderGeometry(0.085, 0.095, 0.24, seg), deep, 0, -0.12, 0, true));
      var foot = mesh(sph(0.1), deep, 0, -0.23, -0.05, true);
      foot.scale.set(1, 0.5, 1.35);
      leg.add(foot);
      g.add(leg);
      legs.push(leg);
    }

    g.userData = { body: bodyPivot, head: head, tail: tail, legs: legs, arms: arms };
    return g;
  }

  // An egg: round below, narrower above, cream with spots.
  function eggGeometry(q) {
    var pts = [];
    var n = q.phone ? 10 : 18;
    for (var i = 0; i <= n; i++) {
      var phi = -Math.PI / 2 + (Math.PI * i) / n;
      var s = Math.sin(phi);
      var r = 0.28 * Math.cos(phi) * (1 - 0.16 * s);
      pts.push(new THREE.Vector2(Math.max(r, 0.0001), 0.35 * (1 + s)));
    }
    return { geo: new THREE.LatheGeometry(pts, q.phone ? 14 : 28), pts: pts };
  }

  function makeEgg(q, shape, k) {
    var g = new THREE.Group();
    var shell = mat(0xfff3d6, { roughness: 0.55, emissive: 0xffb000, emissiveIntensity: 0 });
    var body = mesh(shape.geo, shell, 0, 0, 0, true);
    g.add(body);
    var spotMat = mat(k % 2 ? 0xe0795a : 0x7fae5b, { roughness: 0.6 });
    var count = q.phone ? 4 : 7;
    for (var i = 0; i < count; i++) {
      var at = 3 + ((i * 5 + k) % (shape.pts.length - 6));
      var pt = shape.pts[at];
      var ang = i * 2.4 + k;
      var spot = mesh(new THREE.SphereGeometry(0.05 + 0.02 * ((i + k) % 2), 8, 6), spotMat, Math.cos(ang) * pt.x * 0.9, pt.y, Math.sin(ang) * pt.x * 0.9);
      spot.scale.set(1, 1, 1);
      g.add(spot);
    }
    var twinkles = new THREE.Group();
    var glint = mat(0xffe066, { emissive: 0xffd23f, emissiveIntensity: 1.2, roughness: 0.3 });
    for (var j = 0; j < 4; j++) {
      var sp = mesh(new THREE.IcosahedronGeometry(0.075, 0), glint, Math.cos((j * Math.PI) / 2) * 0.36, 0.82, Math.sin((j * Math.PI) / 2) * 0.36);
      twinkles.add(sp);
    }
    twinkles.visible = false;
    g.add(twinkles);
    g.userData = { shell: shell, twinkles: twinkles };
    return g;
  }

  // A nest of twigs with a ring on the ground that says whether it is
  // waiting (amber, pulsing) or holds an egg (green, steady, twinkles above).
  function makeNest(q, r, c) {
    var g = new THREE.Group();
    var twig = mat(0x8a5a2b, { roughness: 0.9 });
    var straw = mat(0xd9b467, { roughness: 0.95 });
    var rim = mesh(new THREE.TorusGeometry(0.33, 0.09, q.phone ? 6 : 10, q.phone ? 14 : 24), twig, 0, 0.08, 0, true);
    rim.rotation.x = Math.PI / 2;
    g.add(rim);
    var bed = mesh(new THREE.CircleGeometry(0.32, q.phone ? 14 : 24), straw, 0, 0.03, 0);
    bed.rotation.x = -Math.PI / 2;
    bed.receiveShadow = true;
    g.add(bed);
    if (!q.phone) {
      for (var i = 0; i < 8; i++) {
        var a = (i / 8) * Math.PI * 2 + hash(r, c, i);
        var stick = mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.34, 4), twig, Math.cos(a) * 0.36, 0.13, Math.sin(a) * 0.36, true);
        stick.rotation.set(0.5 + hash(r, c, i + 9) * 0.6, a, Math.PI / 2);
        g.add(stick);
      }
    }
    var ringMat = new THREE.MeshBasicMaterial({ color: 0xffa62b, transparent: true, opacity: 0.9, depthWrite: false });
    var ring = mesh(new THREE.RingGeometry(0.4, 0.47, q.phone ? 24 : 48), ringMat, 0, 0.015, 0);
    ring.rotation.x = -Math.PI / 2;
    g.add(ring);
    g.userData = { ring: ring, ringMat: ringMat, covered: false };
    return g;
  }

  function makeRock(q, r, c) {
    var g = new THREE.Group();
    var shade = 0.85 + hash(r, c, 1) * 0.25;
    var stone = new THREE.Color(0x8e8273).multiplyScalar(shade);
    var rockMat = mat(stone, { roughness: 0.95, flatShading: true });
    var h = 0.55 + hash(r, c, 2) * 0.3;
    var rock = mesh(new THREE.DodecahedronGeometry(0.52, 0), rockMat, 0, h * 0.5, 0, true);
    rock.scale.set(1, h / 0.9, 1);
    rock.rotation.y = hash(r, c, 3) * Math.PI;
    rock.receiveShadow = true;
    g.add(rock);
    if (hash(r, c, 4) > 0.4) {
      var moss = mesh(new THREE.SphereGeometry(0.3, q.phone ? 6 : 10, 5), mat(0x5f9e45, { roughness: 1, flatShading: true }), (hash(r, c, 5) - 0.5) * 0.2, h * 0.95, (hash(r, c, 6) - 0.5) * 0.2, true);
      moss.scale.set(1, 0.35, 1);
      g.add(moss);
    }
    if (!q.phone && hash(r, c, 7) > 0.65) {
      g.add(makeFern(q, 0.16 + hash(r, c, 8) * 0.12, (hash(r, c, 9) - 0.5) * 0.3, h * 0.9, 0));
    }
    return g;
  }

  function makeFern(q, size, x, y, z) {
    var g = new THREE.Group();
    g.position.set(x, y, z);
    var leaf = mat(0x3f8f3a, { roughness: 0.9, flatShading: true });
    var n = q.phone ? 5 : 7;
    for (var i = 0; i < n; i++) {
      var f = mesh(new THREE.ConeGeometry(size * 0.28, size * 2.2, 4), leaf, 0, size * 0.9, 0, true);
      var a = (i / n) * Math.PI * 2;
      f.position.set(Math.cos(a) * size * 0.5, size * 0.8, Math.sin(a) * size * 0.5);
      f.rotation.set(Math.sin(a) * 0.9, 0, -Math.cos(a) * 0.9);
      g.add(f);
    }
    return g;
  }

  function makePalm(q, h) {
    var g = new THREE.Group();
    var bark = mat(0x8b6a43, { roughness: 1, flatShading: true });
    for (var i = 0; i < 4; i++) {
      var seg = mesh(new THREE.CylinderGeometry(0.11 - i * 0.012, 0.13 - i * 0.012, h / 4, 7), bark, Math.sin(i * 0.5) * 0.06, h / 8 + (i * h) / 4, 0, true);
      g.add(seg);
    }
    var crown = makeFern(q, 0.55, 0, h - 0.15, 0);
    g.add(crown);
    return g;
  }

  // ------------------------------------------------------------------ scene

  function build(api) {
    css();
    var tier = tierOf();
    var phone = tier === 'phone';
    var q = { phone: phone, seg: phone ? 10 : 18 };
    var root = el('div', 'gp3');
    root.setAttribute('data-testid', 'gp3');
    root.setAttribute('data-tier', tier);
    var stage = el('div', 'gp3-stage');
    stage.setAttribute('data-testid', 'game-board');
    root.appendChild(stage);

    var renderer;
    try {
      if (typeof THREE === 'undefined') {
        throw new Error('three.js is not in this document');
      }
      renderer = new THREE.WebGLRenderer({ antialias: !phone, powerPreference: phone ? 'low-power' : 'high-performance' });
    } catch (e) {
      return { failed: String((e && e.message) || e) };
    }
    renderer.setPixelRatio(phone ? Math.min(window.devicePixelRatio || 1, 2) : window.devicePixelRatio || 1);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.shadowMap.enabled = !phone;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    var canvas = renderer.domElement;
    canvas.setAttribute('data-testid', 'gp3-canvas');
    canvas.setAttribute('tabindex', '0');
    canvas.setAttribute('aria-label', 'the board: swipe to walk, drag to turn the camera');
    stage.appendChild(canvas);

    var hud = el('div', 'gp3-hud');
    var chipLevel = el('span', 'gp3-chip');
    var chipEggs = el('span', 'gp3-chip');
    chipEggs.setAttribute('data-testid', 'gp3-eggs');
    var chipMoves = el('span', 'gp3-chip');
    chipMoves.setAttribute('data-testid', 'gp3-moves');
    hud.appendChild(chipLevel);
    hud.appendChild(chipEggs);
    hud.appendChild(chipMoves);
    stage.appendChild(hud);
    var banner = el('div', 'gp3-banner');
    banner.setAttribute('data-testid', 'gp3-banner');
    banner.hidden = true;
    stage.appendChild(banner);

    var pad = el('div', 'gp3-pad');
    var tools = el('div', 'gp3-tools');
    var dpad = el('div', 'gp3-dpad');
    pad.appendChild(tools);
    pad.appendChild(dpad);
    root.appendChild(pad);

    var scene = new THREE.Scene();
    var camera = new THREE.PerspectiveCamera(42, 1, 0.1, 200);
    var hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1.2);
    scene.add(hemi);
    var sun = new THREE.DirectionalLight(0xffffff, 2.4);
    sun.castShadow = !phone;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.02;
    scene.add(sun);
    scene.add(sun.target);
    var ground = mesh(new THREE.CircleGeometry(60, 40), mat(0x93c27a, { roughness: 1 }), 0, -0.42, 0);
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);
    scene.fog = new THREE.Fog(0xbfe4ef, 18, 60);

    var g = {
      api: api,
      q: q,
      tier: tier,
      root: root,
      stage: stage,
      canvas: canvas,
      renderer: renderer,
      scene: scene,
      camera: camera,
      hemi: hemi,
      sun: sun,
      ground: ground,
      chips: { level: chipLevel, eggs: chipEggs, moves: chipMoves },
      banner: banner,
      tools: tools,
      dpad: dpad,
      mode: 'orbit',
      view: { az: 0.3, el: 0.95, dist: 10, fit: 10, target: new THREE.Vector3() },
      cam: { az: 0.3, el: 0.95, dist: 10, target: new THREE.Vector3(), init: false },
      chase: { yawOff: 0, pitchOff: 0 },
      busy: false,
      dark: null,
      key: null,
      level: null,
      dino: null,
      eggs: [],
      nests: {},
      facing: 'down',
      walk: 0,
      shake: 0,
      hop: 0,
      frames: 0,
      last: 0,
      moves: [],
      sent: null,
    };
    buildControls(g);
    bindInput(g);
    if (window.ResizeObserver) {
      new ResizeObserver(function () {
        resize(g);
      }).observe(root);
    }
    window.addEventListener('resize', function () {
      resize(g);
    });
    var loop = function (now) {
      window.requestAnimationFrame(loop);
      var budget = phone ? 1000 / 30 : 1000 / 60;
      if (g.last && now - g.last < budget - 2) {
        return;
      }
      var dt = g.last ? Math.min(0.1, (now - g.last) / 1000) : 0.016;
      g.last = now;
      tick(g, dt, now / 1000);
      renderer.render(scene, camera);
      g.frames += 1;
    };
    window.requestAnimationFrame(loop);
    window.__gp3 = {
      tier: tier,
      frames: function () {
        return g.frames;
      },
      camera: function () {
        return g.mode;
      },
      setCamera: function (m) {
        setMode(g, m);
      },
      sent: function () {
        return g.moves.slice();
      },
      dino: function () {
        return g.dino ? g.dino.userData.cell.slice() : null;
      },
      covered: function () {
        var n = 0;
        for (var k in g.nests) {
          n += g.nests[k].userData.covered ? 1 : 0;
        }
        return n;
      },
    };
    return g;
  }

  function buildControls(g) {
    var add = function (parent, label, title, testid, cls, onTap) {
      var b = el('button', cls || '', label);
      b.type = 'button';
      b.title = title;
      b.setAttribute('aria-label', title);
      b.setAttribute('data-testid', testid);
      b.addEventListener('click', function (e) {
        e.preventDefault();
        onTap();
      });
      parent.appendChild(b);
      return b;
    };
    g.btn = {};
    g.btn.undo = add(g.tools, '\u21b6 Undo', 'undo the last step', 'game-undo', '', function () {
      send(g, 'undo', {});
    });
    g.btn.restart = add(g.tools, '\u27f2 Restart', 'start this level again', 'game-restart', '', function () {
      send(g, 'restart', {});
    });
    g.btn.camera = add(g.tools, 'Chase cam', 'switch between the orbit and the chase camera', 'game-camera', '', function () {
      setMode(g, g.mode === 'orbit' ? 'chase' : 'orbit');
    });
    [
      ['up', '\u25b2', 'u'],
      ['left', '\u25c0', 'l'],
      ['down', '\u25bc', 'd'],
      ['right', '\u25b6', 'r'],
    ].forEach(function (d) {
      add(g.dpad, d[1], 'walk ' + d[0], 'game-step-' + d[0], d[2], function () {
        walkScreen(g, d[0]);
      });
    });
  }

  function setMode(g, m) {
    if (m !== 'orbit' && m !== 'chase') {
      return;
    }
    g.mode = m;
    g.chase.yawOff = 0;
    g.chase.pitchOff = 0;
    g.root.setAttribute('data-camera', m);
    if (g.btn) {
      g.btn.camera.textContent = m === 'orbit' ? 'Chase cam' : 'Orbit cam';
    }
  }

  // Which way the camera looks along the ground, as an angle: 0 is looking
  // towards row 0 (up the board).
  function cameraAz(g) {
    if (g.mode === 'chase') {
      return FACE[g.facing] + g.chase.yawOff;
    }
    return g.view.az;
  }

  // A screen direction (the arrow pressed, the swipe drawn) turned into the
  // board direction it points at from where the camera stands.
  function boardDir(g, screen) {
    var az = cameraAz(g);
    var fwd = [-Math.sin(az), -Math.cos(az)];
    var right = [Math.cos(az), -Math.sin(az)];
    var v = { up: fwd, down: [-fwd[0], -fwd[1]], right: right, left: [-right[0], -right[1]] }[screen];
    if (Math.abs(v[0]) > Math.abs(v[1])) {
      return v[0] > 0 ? 'right' : 'left';
    }
    return v[1] > 0 ? 'down' : 'up';
  }

  function walkScreen(g, screen) {
    var dir = boardDir(g, screen);
    // In the chase view a step back keeps the dino facing forward, so the
    // camera does not swing round behind it.
    g.sent = { dir: dir, back: g.mode === 'chase' && screen === 'down' };
    if (!g.sent.back) {
      g.facing = dir;
      g.chase.yawOff = 0;
    }
    send(g, 'step', { dir: dir });
  }

  function send(g, move, args) {
    if (g.busy || !g.state) {
      return;
    }
    if (g.state.finished) {
      return;
    }
    if (move === 'step' && g.state.solved) {
      return;
    }
    g.busy = true;
    g.moves.push(move === 'step' ? 'step ' + args.dir : move);
    var done = function () {
      g.busy = false;
    };
    var p = g.api.move(move, args);
    if (p && p.then) {
      p.then(done, done);
    } else {
      done();
    }
  }

  function bindInput(g) {
    var pts = {};
    var gesture = null;
    var c = g.canvas;
    c.addEventListener('pointerdown', function (e) {
      try {
        c.setPointerCapture(e.pointerId);
      } catch (err) {
        // A pointer the browser no longer tracks: the gesture still works
        // without capture.
      }
      pts[e.pointerId] = { x: e.clientX, y: e.clientY };
      var ids = Object.keys(pts);
      if (ids.length === 1) {
        gesture = { x0: e.clientX, y0: e.clientY, t0: performance.now(), az: g.view.az, el: g.view.el, yaw: g.chase.yawOff, pitch: g.chase.pitchOff, pinch: null };
      } else if (ids.length === 2 && gesture) {
        var a = pts[ids[0]];
        var b = pts[ids[1]];
        gesture.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), dist: g.view.dist };
      }
    });
    c.addEventListener('pointermove', function (e) {
      if (!pts[e.pointerId] || !gesture) {
        return;
      }
      pts[e.pointerId] = { x: e.clientX, y: e.clientY };
      var ids = Object.keys(pts);
      if (ids.length >= 2 && gesture.pinch) {
        var a = pts[ids[0]];
        var b = pts[ids[1]];
        var d = Math.hypot(a.x - b.x, a.y - b.y);
        g.view.dist = clampDist(g, (gesture.pinch.dist * gesture.pinch.d) / Math.max(d, 1));
        return;
      }
      var dx = e.clientX - gesture.x0;
      var dy = e.clientY - gesture.y0;
      if (g.mode === 'orbit') {
        g.view.az = gesture.az - dx * 0.009;
        g.view.el = Math.max(0.35, Math.min(1.4, gesture.el + dy * 0.006));
      } else {
        g.chase.yawOff = gesture.yaw - dx * 0.009;
        g.chase.pitchOff = Math.max(-0.35, Math.min(0.5, gesture.pitch + dy * 0.006));
      }
    });
    var end = function (e) {
      if (!pts[e.pointerId]) {
        return;
      }
      var wasPinch = gesture && gesture.pinch;
      delete pts[e.pointerId];
      if (!gesture || wasPinch || Object.keys(pts).length) {
        if (!Object.keys(pts).length) {
          gesture = null;
        }
        return;
      }
      var dx = e.clientX - gesture.x0;
      var dy = e.clientY - gesture.y0;
      var quick = performance.now() - gesture.t0 < 350;
      if (quick && Math.hypot(dx, dy) > 24) {
        // A swipe walks; the camera goes back to where the swipe began.
        g.view.az = gesture.az;
        g.view.el = gesture.el;
        g.chase.yawOff = gesture.yaw;
        g.chase.pitchOff = gesture.pitch;
        walkScreen(g, Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up');
      }
      gesture = null;
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener(
      'wheel',
      function (e) {
        e.preventDefault();
        g.view.dist = clampDist(g, g.view.dist * (e.deltaY > 0 ? 1.1 : 0.9));
      },
      { passive: false }
    );
    window.addEventListener('keydown', function (e) {
      if (!document.body.contains(g.root)) {
        return;
      }
      var keys = { ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down', ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right' };
      if (keys[e.code]) {
        e.preventDefault();
        walkScreen(g, keys[e.code]);
      } else if (e.code === 'KeyZ' || e.code === 'Backspace') {
        e.preventDefault();
        send(g, 'undo', {});
      } else if (e.code === 'KeyC') {
        setMode(g, g.mode === 'orbit' ? 'chase' : 'orbit');
      }
    });
  }

  function clampDist(g, d) {
    return Math.max(g.view.fit * 0.45, Math.min(g.view.fit * 1.8, d));
  }

  function resize(g) {
    var w = Math.max(200, g.root.clientWidth || 320);
    // A phone screen is tall and this frame grows to whatever it asks for, so a
    // stage square in the column left the lower half of the screen empty under
    // the d-pad. On a phone the stage takes half the device height instead.
    var h =
      g.tier === 'phone'
        ? Math.round(Math.max(400, Math.min(620, (screen.height || 800) * 0.5)))
        : Math.round(Math.max(300, Math.min(620, w * (w < 600 ? 0.95 : 0.6))));
    g.stage.style.height = h + 'px';
    g.renderer.setSize(w, h, false);
    g.camera.aspect = w / h;
    g.camera.updateProjectionMatrix();
    fit(g);
  }

  function fit(g) {
    if (!g.level) {
      return;
    }
    var rows = g.level.rows;
    var cols = g.level.cols;
    var half = Math.tan(THREE.MathUtils.degToRad(g.camera.fov / 2));
    var span = Math.max(rows * 0.95, (cols * 0.95) / Math.max(g.camera.aspect, 0.3));
    var d = (span * 0.5 + 1.3) / half;
    var first = !g.view.fit || g.view.fit === 10;
    var scale = g.view.dist / g.view.fit;
    g.view.fit = d;
    g.view.dist = first ? d : d * scale;
  }

  // ------------------------------------------------------------------ level

  function levelKey(p) {
    return [p.level, p.level_name, (p.board || []).join('/')].join('|');
  }

  function buildLevel(g, p) {
    if (g.level && g.level.group) {
      g.scene.remove(g.level.group);
      g.level.group.traverse(function (o) {
        if (o.geometry) {
          o.geometry.dispose();
        }
      });
    }
    var q = g.q;
    var rows = p.board.length;
    var cols = rows ? p.board[0].length : 0;
    var group = new THREE.Group();
    var cx = (cols - 1) / 2;
    var cz = (rows - 1) / 2;
    group.position.set(-cx, 0, -cz);
    g.scene.add(group);
    g.level = { group: group, rows: rows, cols: cols };

    var slab = mesh(new THREE.BoxGeometry(cols + 0.5, 0.5, rows + 0.5), mat(0x7a5634, { roughness: 1 }), cx, -0.3, cz);
    slab.receiveShadow = true;
    group.add(slab);
    var tileGeo = new THREE.BoxGeometry(0.96, 0.16, 0.96);
    var goalTiles = {};
    var sandA = mat(0xf0d9a4, { roughness: 0.95 });
    var sandB = mat(0xe4c88c, { roughness: 0.95 });
    for (var r = 0; r < rows; r++) {
      for (var c = 0; c < cols; c++) {
        var ch = p.board[r].charAt(c);
        var goal = ch === 'o';
        var tile = mesh(tileGeo, goal ? mat(0xf0d9a4, { roughness: 0.95, emissive: 0xffa62b, emissiveIntensity: 0.3 }) : (r + c) % 2 ? sandB : sandA, c, -0.08, r);
        if (goal) {
          goalTiles[r + ',' + c] = tile;
        }
        tile.receiveShadow = true;
        group.add(tile);
        if (ch === '#') {
          var rock = makeRock(q, r, c);
          rock.position.set(c, 0, r);
          group.add(rock);
        }
      }
    }

    g.nests = {};
    (p.goals || []).forEach(function (cell) {
      var n = makeNest(q, cell[0], cell[1]);
      n.position.set(cell[1], 0, cell[0]);
      n.userData.tile = goalTiles[cell[0] + ',' + cell[1]];
      group.add(n);
      g.nests[cell[0] + ',' + cell[1]] = n;
    });

    var shape = eggGeometry(q);
    g.eggs = (p.boxes || []).map(function (cell, i) {
      var e = makeEgg(q, shape, i);
      e.position.set(cell[1], 0, cell[0]);
      e.userData.cell = cell.slice();
      e.userData.from = new THREE.Vector3(cell[1], 0, cell[0]);
      e.userData.to = e.userData.from.clone();
      e.userData.t = 1;
      group.add(e);
      return e;
    });

    var dino = makeDino(q);
    dino.userData.cell = p.player.slice();
    dino.userData.from = new THREE.Vector3(p.player[1], 0, p.player[0]);
    dino.userData.to = dino.userData.from.clone();
    dino.userData.t = 1;
    dino.position.copy(dino.userData.from);
    dino.rotation.y = FACE[g.facing];
    group.add(dino);
    g.dino = dino;

    // Scenery around the board, never on it.
    var decor = [
      [-1.6, -0.9, 1.5],
      [cols + 0.6, -0.4, 1.9],
      [-1.3, rows + 0.2, 1.2],
      [cols + 0.9, rows - 0.2, 1.4],
    ];
    decor.forEach(function (d, i) {
      if (q.phone && i > 1) {
        return;
      }
      var palm = makePalm(q, d[2]);
      palm.position.set(d[0], -0.42, d[1]);
      group.add(palm);
    });
    var span = Math.max(rows, cols);
    g.sun.position.set(span * 0.6, span * 1.4, span * 0.9);
    g.sun.target.position.set(0, 0, 0);
    var sc = g.sun.shadow.camera;
    sc.left = -span;
    sc.right = span;
    sc.top = span;
    sc.bottom = -span;
    sc.near = 0.5;
    sc.far = span * 4;
    sc.updateProjectionMatrix();

    g.view.fit = 10;
    fit(g);
    g.view.target.set(0, 0, 0);
    if (!g.cam.init) {
      g.cam.az = g.view.az;
      g.cam.el = g.view.el;
      g.cam.dist = g.view.dist;
      g.cam.init = true;
    }
  }

  // Move what moved. Eggs keep their identity across a step: the ones still
  // on the same cell stay, and the rest are paired by distance.
  function update(g, p) {
    var d = g.dino;
    var was = d.userData.cell;
    var now = p.player;
    if (was[0] !== now[0] || was[1] !== now[1]) {
      var dr = now[0] - was[0];
      var dc = now[1] - was[1];
      var dist = Math.abs(dr) + Math.abs(dc);
      if (dist === 1 && g.sent && g.lastSeq !== undefined) {
        var dir = dr < 0 ? 'up' : dr > 0 ? 'down' : dc < 0 ? 'left' : 'right';
        if (!(g.sent.back && dir === g.sent.dir)) {
          var undoing = g.moves.length && g.moves[g.moves.length - 1] === 'undo';
          if (!undoing) {
            g.facing = dir;
          }
        }
      }
      d.userData.from = d.position.clone();
      d.userData.to = new THREE.Vector3(now[1], 0, now[0]);
      d.userData.t = dist === 1 ? 0 : 1;
      if (dist !== 1) {
        d.position.copy(d.userData.to);
      }
      d.userData.cell = now.slice();
    }

    var next = (p.boxes || []).map(function (b) {
      return b.slice();
    });
    var free = [];
    var claimed = {};
    g.eggs.forEach(function (e) {
      var k = next.findIndex(function (b, i) {
        return !claimed[i] && b[0] === e.userData.cell[0] && b[1] === e.userData.cell[1];
      });
      if (k >= 0) {
        claimed[k] = true;
      } else {
        free.push(e);
      }
    });
    free.forEach(function (e) {
      var best = -1;
      var bestD = 1e9;
      next.forEach(function (b, i) {
        if (claimed[i]) {
          return;
        }
        var dd = Math.abs(b[0] - e.userData.cell[0]) + Math.abs(b[1] - e.userData.cell[1]);
        if (dd < bestD) {
          bestD = dd;
          best = i;
        }
      });
      if (best < 0) {
        return;
      }
      claimed[best] = true;
      var b = next[best];
      e.userData.from = e.position.clone();
      e.userData.to = new THREE.Vector3(b[1], 0, b[0]);
      e.userData.t = bestD === 1 ? 0 : 1;
      if (bestD !== 1) {
        e.position.copy(e.userData.to);
      }
      e.userData.cell = b.slice();
      d.userData.push = 1;
    });
  }

  function covers(g, p) {
    var on = {};
    (p.boxes || []).forEach(function (b) {
      on[b[0] + ',' + b[1]] = true;
    });
    for (var k in g.nests) {
      var n = g.nests[k];
      var was = n.userData.covered;
      n.userData.covered = !!on[k];
      if (!was && n.userData.covered) {
        n.userData.flash = 1;
      }
    }
    g.eggs.forEach(function (e) {
      e.userData.home = !!on[e.userData.cell[0] + ',' + e.userData.cell[1]] && !!g.nests[e.userData.cell[0] + ',' + e.userData.cell[1]];
    });
  }

  // ------------------------------------------------------------------ frame

  function ease(t) {
    return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
  }

  function tick(g, dt, t) {
    var dark = isDark();
    if (dark !== g.dark) {
      g.dark = dark;
      var pal = dark ? SKY.dark : SKY.light;
      g.scene.background = new THREE.Color(pal.sky);
      g.scene.fog.color.set(pal.sky);
      g.ground.material.color.set(pal.ground);
      g.hemi.color.set(pal.hemiSky);
      g.hemi.groundColor.set(pal.hemiGround);
      g.hemi.intensity = pal.hemi;
      g.sun.color.set(pal.sun);
      g.sun.intensity = pal.sunI;
      g.stage.style.background = '#' + new THREE.Color(pal.sky).getHexString();
    }
    if (!g.dino) {
      return;
    }
    var d = g.dino;
    var u = d.userData;
    var moving = false;
    if (u.t < 1) {
      u.t = Math.min(1, u.t + dt / 0.22);
      d.position.lerpVectors(u.from, u.to, ease(u.t));
      moving = true;
    }
    g.eggs.forEach(function (e) {
      var eu = e.userData;
      if (eu.t < 1) {
        eu.t = Math.min(1, eu.t + dt / 0.22);
        e.position.lerpVectors(eu.from, eu.to, ease(eu.t));
        e.rotation.y += dt * 4;
      }
      var lift = eu.home ? 0.05 : 0;
      e.position.y += (lift - e.position.y) * Math.min(1, dt * 8);
      eu.shell.emissiveIntensity += ((eu.home ? 0.45 : 0) - eu.shell.emissiveIntensity) * Math.min(1, dt * 6);
      eu.twinkles.visible = !!eu.home;
      if (eu.home) {
        eu.twinkles.rotation.y = t * 1.6;
        eu.twinkles.position.y = Math.sin(t * 3) * 0.04;
      }
    });
    for (var k in g.nests) {
      var n = g.nests[k].userData;
      var tm = n.tile && n.tile.material;
      if (n.covered) {
        n.ringMat.color.set(0x2fd47a);
        n.ringMat.opacity = 1;
        var s = 1 + (n.flash || 0) * 0.5;
        n.ring.scale.set(s, s, s);
        n.flash = Math.max(0, (n.flash || 0) - dt * 2);
        if (tm) {
          tm.color.set(0x7fdc8f);
          tm.emissive.set(0x1fbf5f);
          tm.emissiveIntensity = 0.55;
        }
      } else {
        n.ringMat.color.set(0xff9a1f);
        n.ringMat.opacity = 0.55 + 0.4 * Math.sin(t * 4 + k.length);
        var w = 1 + 0.08 * Math.sin(t * 4);
        n.ring.scale.set(w, w, w);
        if (tm) {
          tm.color.set(0xf6c77a);
          tm.emissive.set(0xff8a00);
          tm.emissiveIntensity = 0.18 + 0.14 * Math.sin(t * 4 + k.length);
        }
      }
    }

    // Facing, walk cycle, push lean, a shake for a refused step, a hop for a
    // solved level.
    var want = FACE[g.facing];
    var da = Math.atan2(Math.sin(want - d.rotation.y), Math.cos(want - d.rotation.y));
    d.rotation.y += da * Math.min(1, dt * 12);
    g.walk = moving ? g.walk + dt * 16 : g.walk * Math.max(0, 1 - dt * 10);
    var sw = moving ? Math.sin(g.walk) * 0.6 : 0;
    u.legs[0].rotation.x = sw;
    u.legs[1].rotation.x = -sw;
    u.push = Math.max(0, (u.push || 0) - dt * 2.5);
    u.body.rotation.x = -0.25 * u.push;
    u.arms.forEach(function (a) {
      a.rotation.x = -0.9 * u.push;
    });
    u.tail.rotation.y = Math.sin(t * 2.2) * 0.25 + (moving ? Math.sin(g.walk) * 0.2 : 0);
    u.head.rotation.z = g.shake > 0 ? Math.sin(g.shake * 40) * 0.25 * g.shake : 0;
    g.shake = Math.max(0, g.shake - dt * 2);
    var hop = g.hop > 0 ? Math.abs(Math.sin(g.hop * 9)) * 0.25 * Math.min(1, g.hop) : 0;
    g.hop = Math.max(0, g.hop - dt);
    u.body.position.y = (moving ? Math.abs(Math.sin(g.walk)) * 0.04 : Math.sin(t * 2) * 0.01) + hop;

    // Camera: the orbit circles the board; the chase trails the dino.
    var target = new THREE.Vector3();
    var az;
    var el;
    var dist;
    if (g.mode === 'chase') {
      d.getWorldPosition(target);
      target.y += 0.55;
      az = FACE[g.facing] + g.chase.yawOff;
      el = Math.max(0.25, Math.min(1.2, 0.7 + g.chase.pitchOff));
      dist = 4.1;
    } else {
      target.copy(g.view.target);
      az = g.view.az;
      el = g.view.el;
      dist = g.view.dist;
    }
    var k2 = Math.min(1, dt * 6);
    var dAz = Math.atan2(Math.sin(az - g.cam.az), Math.cos(az - g.cam.az));
    g.cam.az += dAz * k2;
    g.cam.el += (el - g.cam.el) * k2;
    g.cam.dist += (dist - g.cam.dist) * k2;
    g.cam.target.lerp(target, k2);
    var hr = g.cam.dist * Math.cos(g.cam.el);
    g.camera.position.set(g.cam.target.x + Math.sin(g.cam.az) * hr, g.cam.target.y + g.cam.dist * Math.sin(g.cam.el), g.cam.target.z + Math.cos(g.cam.az) * hr);
    g.camera.lookAt(g.cam.target);
  }

  // ------------------------------------------------------------------ chrome

  function chrome(g, api, p, s) {
    var goals = (p.goals || []).length;
    g.chips.level.textContent = 'Level ' + ((p.level || 0) + 1) + (p.level_name ? ' \u00b7 ' + p.level_name : '');
    g.chips.eggs.textContent = 'Eggs in nests ' + (p.on_goal || 0) + '/' + goals;
    g.chips.eggs.className = 'gp3-chip' + (goals && p.on_goal === goals ? ' ok' : '');
    g.chips.moves.textContent = 'Moves ' + (p.steps || '').length + ' \u00b7 Pushes ' + (p.pushes || 0);
    var over = !!(p.finished || s.status === 'over');
    g.btn.undo.disabled = over || !(p.steps || '').length;
    g.btn.restart.disabled = over;
    Array.prototype.forEach.call(g.dpad.querySelectorAll('button'), function (b) {
      b.disabled = over || !!p.solved;
    });

    g.banner.innerHTML = '';
    g.banner.hidden = !p.solved;
    if (!p.solved) {
      api.status('Level ' + ((p.level || 0) + 1) + ': push every egg into a nest');
      return;
    }
    var recs = p.records || [];
    var rec = recs[recs.length - 1] || {};
    if (p.finished) {
      g.banner.appendChild(el('b', '', 'Every nest is full!'));
      var table = el('table');
      recs.forEach(function (r) {
        var tr = el('tr');
        tr.appendChild(el('td', '', 'Level ' + (r.level + 1)));
        tr.appendChild(el('td', '', count(r.steps, 'move', 'moves')));
        tr.appendChild(el('td', '', count(r.pushes, 'push', 'pushes')));
        tr.appendChild(el('td', '', clock(r.ms)));
        table.appendChild(tr);
      });
      g.banner.appendChild(table);
      api.status('all ' + recs.length + ' levels solved');
      return;
    }
    g.banner.appendChild(el('b', '', 'Level solved!'));
    var time = clock(rec.ms);
    g.banner.appendChild(el('span', '', count(rec.steps, 'move', 'moves') + ' \u00b7 ' + count(rec.pushes, 'push', 'pushes') + (time ? ' \u00b7 ' + time : '')));
    var next = el('button', 'go', 'Next level \u25b6');
    next.type = 'button';
    next.setAttribute('data-testid', 'game-next');
    next.addEventListener('click', function () {
      send(g, 'next', {});
    });
    g.banner.appendChild(next);
    api.status('level ' + ((p.level || 0) + 1) + ' solved in ' + count(rec.steps, 'move', 'moves') + (time ? ', ' + time : ''));
  }

  // The flat board, for a frame without WebGL.
  function flat(api, s, why) {
    var p = (s.view || {}).public || {};
    var rows = p.board || [];
    var cols = rows.length ? rows[0].length : 0;
    var b = api.board(p.level_name || 'level ' + ((p.level || 0) + 1), rows.length, cols, null);
    for (var r = 0; r < rows.length; r++) {
      for (var c = 0; c < rows[r].length; c++) {
        var ch = rows[r].charAt(c);
        if (ch === '#') {
          b.put(r, c, 'wall');
        } else if (ch === 'o') {
          b.put(r, c, 'goal', '\u25cb');
        }
      }
    }
    (p.boxes || []).forEach(function (box) {
      var on = rows[box[0]] && rows[box[0]].charAt(box[1]) === 'o';
      b.put(box[0], box[1], on ? 'hit' : null, on ? '\u25cf' : '\u25a0', on ? '#2f9e5b' : '#495057');
    });
    if (p.player) {
      b.put(p.player[0], p.player[1], 'pick', '\u263a', '#0b7285');
    }
    if (why) {
      api.note('3D is off here: ' + why);
    }
    if (p.finished) {
      api.status('all ' + (p.records || []).length + ' levels solved');
      return;
    }
    if (p.solved) {
      api.status('level solved in ' + (p.steps || '').length + ' moves');
      api.button('next level', function () {
        api.move('next', {});
      }, 'game-next');
      return;
    }
    api.status('level ' + ((p.level || 0) + 1) + ': ' + (p.on_goal || 0) + ' of ' + (p.goals || []).length + ' eggs in nests');
    ['up', 'down', 'left', 'right'].forEach(function (d) {
      api.button(d, function () {
        api.move('step', { dir: d });
      }, 'game-step-' + d);
    });
    api.button('undo', function () {
      api.move('undo', {});
    }, 'game-undo');
    api.button('restart', function () {
      api.move('restart', {});
    }, 'game-restart');
  }

  return {
    title: 'Dino and the eggs',
    draw: function (api, s) {
      var p = (s.view || {}).public || {};
      if (!G) {
        G = build(api);
      }
      if (G.failed || !p.board || !p.player) {
        flat(api, s, G.failed);
        return;
      }
      G.api = api;
      api.boards.appendChild(G.root);
      var key = levelKey(p);
      var prev = G.state;
      if (key !== G.key) {
        G.key = key;
        G.facing = 'down';
        buildLevel(G, p);
      } else if (prev) {
        var refused = s.seq === G.lastSeq && G.sent;
        update(G, p);
        if (refused) {
          G.shake = 1;
        }
        if (p.solved && !prev.solved) {
          G.hop = 1.6;
        }
      }
      covers(G, p);
      G.state = p;
      G.lastSeq = s.seq;
      G.sent = null;
      chrome(G, api, p, s);
      resize(G);
    },
  };
})();
