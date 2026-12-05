const fs = require('fs');
const path = require('path');

const ENV_FILE = path.resolve(__dirname, '.env');
const ALLOWED_PREFIXES = ['OPENAI_', 'OPENSPEAK_'];

function parseDotEnv(filePath) {
  if (!fs.existsSync(filePath)) {
    return {};
  }
  const values = {};
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

function inlineDotEnvPlugin(envValues) {
  return ({ types: t }) => ({
    name: 'openspeak-inline-dotenv',
    visitor: {
      MemberExpression(nodePath) {
        const obj = nodePath.get('object');
        if (
          !obj.isMemberExpression() ||
          !obj.get('object').isIdentifier({ name: 'process' }) ||
          !obj.get('property').isIdentifier({ name: 'env' })
        ) {
          return;
        }
        const prop = nodePath.node.property;
        const key =
          !nodePath.node.computed && t.isIdentifier(prop)
            ? prop.name
            : nodePath.node.computed && t.isStringLiteral(prop)
              ? prop.value
              : null;
        if (!key || !ALLOWED_PREFIXES.some(prefix => key.startsWith(prefix))) {
          return;
        }
        const resolved = process.env[key] ?? envValues[key] ?? '';
        nodePath.replaceWith(t.stringLiteral(resolved));
      },
    },
  });
}

module.exports = function (api) {
  api.cache.using(() => (fs.existsSync(ENV_FILE) ? String(fs.statSync(ENV_FILE).mtimeMs) : 'none'));
  const envValues = parseDotEnv(ENV_FILE);

  return {
    presets: ['module:@react-native/babel-preset'],
    plugins: [inlineDotEnvPlugin(envValues)],
  };
};
