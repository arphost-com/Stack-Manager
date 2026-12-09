// Read the catalog defaults only. Never derive help from an operator's edited .env.
export function templateEnvironment(template) {
  const fields = new Map();
  const comments = [];
  for (const line of (template.env_content || '').split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith('#')) {
      comments.push(trimmed.slice(1).trim());
      continue;
    }
    const assignment = /^(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(.*)$/.exec(trimmed);
    if (assignment) {
      const [, key, value] = assignment;
      fields.set(key, { key, value: value.replace(/\s+#.*$/, '').trim(), help: comments.join(' ') });
    }
    comments.length = 0;
  }

  for (const [token, key, operator, argument] of (template.compose_content || '').matchAll(/\$\$|\$\{([A-Za-z_]\w*)(?:(:?[-?+])([^}]*))?\}/g)) {
    if (token === '$$') continue;
    const field = fields.get(key) || { key, help: '' };
    if (operator?.endsWith('?')) field.required = true;
    if (operator?.endsWith('-') && field.fallback === undefined) field.fallback = argument;
    fields.set(key, field);
  }

  return [...fields.values()].map(({ key, value, help, required, fallback }) => {
    const effectiveDefault = value || fallback || '';
    const placeholder = /^['"]?change[-_ ]?me\b/i.test(effectiveDefault);
    const secret = /PASSWORD|PASSWD|SECRET|TOKEN|PRIVATE_KEY|AUTH_KEY|API_KEY/.test(key);
    let setting = 'Review';
    if (placeholder) setting = 'Replace placeholder';
    else if (required && !effectiveDefault) setting = 'Required for Compose';
    else if (effectiveDefault) setting = secret ? 'Template value supplied' : effectiveDefault;
    else if (value !== undefined || fallback !== undefined) setting = 'Blank by default';
    return { key, setting, help };
  });
}
