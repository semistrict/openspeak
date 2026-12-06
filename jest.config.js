module.exports = {
  preset: 'react-native',
  testPathIgnorePatterns: [
    '/node_modules/',
    '<rootDir>/worker/',
    '<rootDir>/mobile/',
    '<rootDir>/desktop/',
  ],
  transformIgnorePatterns: [
    'node_modules/(?!(react-native|@react-native|@openspeak/core|@bouncer/client)/)',
  ],
};
