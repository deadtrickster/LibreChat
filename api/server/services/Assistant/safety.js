/**
 * A safety level and what it turns into. One table, read by the server on every tier 1 tool
 * call; the UI only shows it. A kid's level is set by a guardian; an adult's is the default.
 */

const LEVELS = ['strict', 'standard', 'relaxed'];
const DEFAULT_LEVEL = 'standard';

/** Tools every kid level may call; adults get these plus the session handoff. */
const KID_BASE_TOOLS = [
  'reminder_create',
  'reminder_list',
  'reminder_cancel',
  'memory_remember',
  'memory_recall',
  'kb_search',
  'home',
  'web_search',
  'web_fetch',
];

const SAFETY_TABLE = {
  strict: {
    safeSearch: 'strict',
    fetchFilter: 'allowlist',
    imageSearch: false,
    notify: 'every_search',
    prompt:
      'You are talking with a child. Answer in a few short sentences with plain words. ' +
      'Stay away from violence, sex, drugs, gambling and other mature topics; if asked, say ' +
      'that is a question for a parent.',
  },
  standard: {
    safeSearch: 'moderate',
    fetchFilter: 'check',
    imageSearch: true,
    notify: 'none',
    prompt:
      'You are talking with a child. Keep answers age-appropriate and short. Stay away from ' +
      'mature topics; if asked, say that is a question for a parent.',
  },
  relaxed: {
    safeSearch: 'off',
    fetchFilter: 'off',
    imageSearch: true,
    notify: 'none',
    prompt: 'You are talking with a child. Keep answers age-appropriate.',
  },
};

/** A kid searches with strict safe search at every level; a guardian cannot lower it. */
const KID_SAFESEARCH = 'strict';

const OVERRIDE_KEYS = {
  fetchFilter: ['off', 'check', 'allowlist'],
  imageSearch: [true, false],
  notify: ['none', 'every_search'],
};

/** Sites a strict kid may fetch besides the guardian's own allow-list. */
const KID_SAFE_SITES = [
  'kids.britannica.com',
  'kids.nationalgeographic.com',
  'natgeokids.com',
  'simple.wikipedia.org',
  'dkfindout.com',
  'kinder.wdr.de',
  'kindernetz.de',
  'blinde-kuh.de',
  'fragfinn.de',
  'klexikon.de',
];

const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

function cleanOverrides(input) {
  const out = {};
  if (!input || typeof input !== 'object') {
    return out;
  }
  for (const [key, allowed] of Object.entries(OVERRIDE_KEYS)) {
    if (input[key] !== undefined && input[key] !== null) {
      if (!allowed.includes(input[key])) {
        throw badRequest(`${key} must be one of ${allowed.join(', ')}`);
      }
      out[key] = input[key];
    }
  }
  if (input.allowSites !== undefined) {
    if (!Array.isArray(input.allowSites) || input.allowSites.length > 200) {
      throw badRequest('allowSites must be a list of host names');
    }
    out.allowSites = input.allowSites
      .map((s) => String(s).trim().toLowerCase())
      .filter((s) => /^[a-z0-9.-]{1,253}$/.test(s));
  }
  if (input.disableTools !== undefined) {
    if (!Array.isArray(input.disableTools)) {
      throw badRequest('disableTools must be a list of tool names');
    }
    out.disableTools = input.disableTools.filter((t) => KID_BASE_TOOLS.includes(t));
  }
  return out;
}

/**
 * What a level plus overrides means for one call. Unknown levels fall back to the default.
 * `kid` pins safe search to strict whatever the level says.
 */
function effectiveSafety(safety = {}, { kid = false } = {}) {
  const level = LEVELS.includes(safety?.level) ? safety.level : DEFAULT_LEVEL;
  const base = SAFETY_TABLE[level];
  const overrides = safety?.overrides ?? {};
  return {
    level,
    safeSearch: kid ? KID_SAFESEARCH : base.safeSearch,
    fetchFilter: overrides.fetchFilter ?? base.fetchFilter,
    imageSearch: overrides.imageSearch ?? base.imageSearch,
    notify: overrides.notify ?? base.notify,
    allowSites: [...KID_SAFE_SITES, ...(overrides.allowSites ?? [])],
    tools: KID_BASE_TOOLS.filter((t) => !(overrides.disableTools ?? []).includes(t)),
    prompt: base.prompt,
  };
}

/** Whether a URL's host is on the list, a subdomain counting as its parent. */
function siteAllowed(url, sites) {
  let host;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return sites.some((site) => {
    const bare = site.replace(/^www\./, '');
    return host === bare || host.endsWith(`.${bare}`);
  });
}

module.exports = {
  LEVELS,
  DEFAULT_LEVEL,
  SAFETY_TABLE,
  KID_BASE_TOOLS,
  KID_SAFE_SITES,
  KID_SAFESEARCH,
  cleanOverrides,
  effectiveSafety,
  siteAllowed,
};
