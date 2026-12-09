import { policyError } from '../permissions/policies.js';

export function openCodeEndpoint() {
  const value = process.env.ORACULO_OPENCODE_URL?.trim();
  if (!value) return null;

  let url;
  try {
    url = new URL(value);
  } catch {
    throw policyError('ORACULO_OPENCODE_URL deve ser uma URL absoluta.', 'AGENT_POLICY_UNSUPPORTED');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
      url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw policyError(
      'Use a URL base HTTPS do OpenCode, ou HTTP em loopback, sem caminho nem credenciais.',
      'AGENT_POLICY_UNSUPPORTED',
    );
  }
  return url;
}

export function openCodeHeaders() {
  const token = process.env.ORACULO_OPENCODE_TOKEN;
  const password = process.env.ORACULO_OPENCODE_PASSWORD ?? process.env.OPENCODE_PASSWORD;
  if (token) return { authorization: `Bearer ${token}` };
  if (password) return { authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}` };
  return {};
}
