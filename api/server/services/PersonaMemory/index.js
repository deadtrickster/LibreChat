const store = require('./store');
const tools = require('./tools');
const context = require('./context');
const extract = require('./extract');
const connection = require('./connection');
const { backfillScope } = require('./backfill');

module.exports = {
  isEnabled: connection.isEnabled,
  setDb: connection.setDb,
  ensureSchema: store.ensureSchema,
  MemoryError: store.MemoryError,
  remember: store.remember,
  recall: store.recall,
  forget: store.forget,
  relate: store.relate,
  aboutPerson: store.aboutPerson,
  personProfile: store.personProfile,
  setPersonSummary: store.setPersonSummary,
  resolveThirdParty: store.resolveThirdParty,
  observeMessage: store.observeMessage,
  listMemory: store.listMemory,
  forgetPersona: store.forgetPersona,
  personaOwner: store.personaOwner,
  audienceOf: store.audienceOf,
  scopeOfAudience: store.scopeOfAudience,
  withinAudience: store.withinAudience,
  backfillScope,
  MEMORY_TOOL_NAMES: tools.MEMORY_TOOL_NAMES,
  memoryToolDefinitions: tools.memoryToolDefinitions,
  executeMemoryTool: tools.executeMemoryTool,
  memoryTools: tools.memoryTools,
  buildMemoryContext: context.buildMemoryContext,
  extractorConfig: extract.extractorConfig,
  extractMemories: extract.extractMemories,
  scheduleExtraction: extract.scheduleExtraction,
};
