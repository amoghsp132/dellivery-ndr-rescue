import { readFileSync } from 'node:fs';

const env = process.env;
const num = (name, fallback) => (env[name] ? Number(env[name]) : fallback);

export const config = {
  port: num('PORT', 3000),
  dbPath: env.DB_PATH || './ndr.db',
  tmsBaseUrl: (env.TMS_BASE_URL || 'https://d2fx6o52qv8n2b.cloudfront.net').replace(/\/$/, ''),
  tmsApiKey: env.TMS_API_KEY || '',
  tmsRatePerMin: num('TMS_RATE_PER_MIN', 28),
  evalHooks: env.EVAL_HOOKS === 'true' || env.EVAL_HOOKS === '1',
  llm: {
    baseUrl: (env.LLM_BASE_URL || '').replace(/\/$/, ''),
    apiKey: env.LLM_API_KEY || '',
    model: env.LLM_MODEL || '',
    reasoning: env.LLM_REASONING || '', // e.g. low, for models that think before they answer
    inrIn: num('LLM_INR_PER_M_INPUT', 15),
    inrOut: num('LLM_INR_PER_M_OUTPUT', 60),
  },
  demoLogins: env.DEMO_LOGINS !== 'false',
  opsUser: env.OPS_USER || 'ops',
  opsPassword: env.OPS_PASSWORD || 'rescue-demo',
  sessionSecret: env.SESSION_SECRET || '',
  pollSeconds: num('POLL_SECONDS', 300),
  autoOutreachMax: num('AUTO_OUTREACH_MAX', 40),
  reminderMinutes: num('REMINDER_MINUTES', 60),
  handoffMinutes: num('HANDOFF_MINUTES', 60),
  waInrPerTemplate: num('WA_INR_PER_TEMPLATE', 0.15),
  publicUrl: (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || '').replace(/\/$/, ''),
};

const brands = JSON.parse(readFileSync(new URL('../config/brands.json', import.meta.url)));

/** Brand settings = defaults overlaid with that brand's own keys. */
export function brandConfig(name) {
  const own = brands[name] || {};
  return { ...brands.default, ...own, allow: { ...brands.default.allow, ...own.allow } };
}
export const allBrandNames = () => Object.keys(brands).filter((b) => b !== 'default');
