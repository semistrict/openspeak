const fs = require('fs');
const path = require('path');

const ROOT_ENV_FILE = path.resolve(__dirname, '..', '.env');
const LOCAL_ENV_FILE = path.resolve(__dirname, '.env');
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
    name: 'openspeak-expo-inline-dotenv',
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
  api.cache.using(() => {
    const rootMtime = fs.existsSync(ROOT_ENV_FILE) ? String(fs.statSync(ROOT_ENV_FILE).mtimeMs) : '0';
    const localMtime = fs.existsSync(LOCAL_ENV_FILE) ? String(fs.statSync(LOCAL_ENV_FILE).mtimeMs) : '0';
    return `${rootMtime}:${localMtime}`;
  });

  const envValues = {
    ...parseDotEnv(ROOT_ENV_FILE),
    ...parseDotEnv(LOCAL_ENV_FILE),
  };

  return {
    presets: ['babel-preset-expo'],
    plugins: [inlineDotEnvPlugin(envValues)],
  };
};
