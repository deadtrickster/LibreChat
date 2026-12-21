module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  transform: {
    '\\.[jt]sx?$': ['babel-jest', { configFile: require('node:path').join(__dirname, 'babel.config.cjs') }],
  },
  moduleFileExtensions: ['ts', 'tsx', 'js', 'mjs', 'json'],
  restoreMocks: true,
  clearMocks: true,
};
