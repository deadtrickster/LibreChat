// Runs inside the staging api container (node, fetch). Creates the public agents as Alex (admin)
// and prints a modelSpecs block shaped like production's: agent specs plus the agents endpoint
// group, so an agent that is not a spec still shows in the model menu.
const base = 'http://127.0.0.1:3080';
const password = process.env.E2E_PASSWORD;
// uaParser refuses requests that do not look like a browser.
const userAgent =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';

async function call(path, { token, method = 'GET', body } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      'content-type': 'application/json',
      'user-agent': userAgent,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 300)}`);
  }
  return text ? JSON.parse(text) : null;
}

const { token } = await call('/api/auth/login', {
  method: 'POST',
  body: { email: 'alex@e2e.test', password },
});

// Agent creation drops MCP tools the server does not list yet, so wait for every server.
const wanted = [
  'generate_image_mcp_imagegen',
  'image_upload_mcp_imagegen',
  'image_edit_mcp_imagegen',
  'render_scad_mcp_cad',
  'render_animation_mcp_cad',
  'approval_probe_mcp_probe',
  'approval_secret_mcp_probe',
  'open_counter_mcp_counter',
  // The games service's model-facing four. `game_move` and `game_state` are marked app-only,
  // so they are callable from the board's frame and never appear here.
  'game_create_mcp_games',
  'game_get_mcp_games',
  'game_test_mcp_games',
  'game_play_mcp_games',
  'read_notes_mcp_cad',
  'cad_openscad_mcp_cadlive',
  'cad_cadquery_mcp_cadlive',
  'cad_build123d_mcp_cadlive',
  'cad_freecad_mcp_cadlive',
];
for (let i = 0; ; i++) {
  const tools = await call('/api/mcp/tools', { token }).catch(() => ({}));
  const keys = JSON.stringify(tools);
  if (wanted.every((w) => keys.includes(w))) {
    break;
  }
  if (i > 60) {
    throw new Error('MCP tools never appeared');
  }
  await new Promise((r) => setTimeout(r, 1000));
}

// The Blender service lives outside the stack and is configured only when up.sh was given one.
let blenderTools = [];
if (process.env.BLENDER_MCP_URL) {
  for (let i = 0; ; i++) {
    const keys = JSON.stringify(await call('/api/mcp/tools', { token }).catch(() => ({})));
    blenderTools = [...new Set(keys.match(/[a-z0-9_]+_mcp_blender/g) ?? [])];
    if (blenderTools.length) {
      break;
    }
    if (i > 60) {
      throw new Error('Blender MCP tools never appeared');
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

async function agent(name, description, tools, model = 'mock-chat', provider = 'Mock', extra = {}) {
  const created = await call('/api/agents', {
    token,
    method: 'POST',
    body: {
      name,
      description,
      provider,
      model,
      instructions: `You are ${name}.`,
      model_parameters: {},
      tools,
      ...extra,
    },
  });
  await call(`/api/permissions/agent/${created._id}`, {
    token,
    method: 'PUT',
    body: { updated: [], removed: [], public: true, publicAccessRoleId: 'agent_viewer' },
  });
  if (!(created.tools ?? []).length && tools.length) {
    throw new Error(`${name}: tools were dropped`);
  }
  return created.id;
}

const assistant = await agent('Mock Assistant', 'Default agent with image generation', [
  'generate_image_mcp_imagegen',
  'image_upload_mcp_imagegen',
  'image_edit_mcp_imagegen',
]);
const helper = await agent('Mock Helper', 'Second agent on another model', [], 'mock-chat-2');
// Public but not a model spec, as in production: the menu must still offer it.
await agent('CAD designer', 'Designs printable parts with OpenSCAD', [
  'render_scad_mcp_cad',
  'read_notes_mcp_cad',
  'render_animation_mcp_cad',
  'cad_openscad_mcp_cadlive',
  'cad_cadquery_mcp_cadlive',
  'cad_build123d_mcp_cadlive',
  'cad_freecad_mcp_cadlive',
]);
// Public, not a model spec: its probe tools pause for the person's approval.
await agent('Approval Probe', 'Runs commands once the person approves them', [
  'approval_probe_mcp_probe',
  'approval_secret_mcp_probe',
]);
// The MCP App proof: one tool, and the View it declares does the stepping.
await agent('Counter demo', 'Opens the counter app', ['open_counter_mcp_counter']);
// The games proof: the model authors and opens a match, the App view plays it.
await agent('Game maker', 'Makes games and puts them on screen', [
  'game_create_mcp_games',
  'game_get_mcp_games',
  'game_test_mcp_games',
  'game_play_mcp_games',
]);
// The Blender tools and the skill catalog, as production's default agents would carry them.
if (blenderTools.length) {
  await agent('Blender studio', 'Builds and renders Blender scenes', blenderTools, 'mock-chat', 'Mock', {
    skills_enabled: true,
    skills_scope: 'all',
  });
}
// An agent whose provider is out of credit: its model answers 402 on every turn.
const broke = await agent(
  'Broke Agent',
  'An agent whose provider is out of credit',
  [],
  'broke-402',
  'Broke',
);

console.log(`modelSpecs:
  enforce: false
  prioritize: true
  addedEndpoints: ["agents", "Mock", "Broke", "Dead", "Flaky"]
  list:
    - name: "mock-assistant"
      default: true
      label: "Mock Assistant"
      preset: { endpoint: "agents", agent_id: "${assistant}" }
    - name: "mock-helper"
      label: "Mock Helper"
      preset: { endpoint: "agents", agent_id: "${helper}" }
    - name: "mock-broke"
      label: "Broke Agent"
      preset: { endpoint: "agents", agent_id: "${broke}" }`);
