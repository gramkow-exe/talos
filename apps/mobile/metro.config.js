// Metro for the npm-workspaces monorepo:
//  - watch the repo root so @talos/core and @talos/ui TypeScript sources (with `.ts` import
//    extensions) are bundled straight from packages/*;
//  - React and React Native always resolve to this app's copies: the root node_modules holds other
//    apps' React versions, and two Reacts in one bundle break hooks.
const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, '../..');
const config = getDefaultConfig(projectRoot);

config.watchFolders = [...new Set([...(config.watchFolders ?? []), workspaceRoot])];
config.resolver.nodeModulesPaths = [path.resolve(projectRoot, 'node_modules'), path.resolve(workspaceRoot, 'node_modules')];

const SINGLETONS = new Set(['react', 'react-native', 'react-dom', 'scheduler']);
const anchor = path.join(projectRoot, 'package.json');
const upstream = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const pkg = moduleName.startsWith('@') ? moduleName.split('/').slice(0, 2).join('/') : moduleName.split('/')[0];
  const ctx = SINGLETONS.has(pkg) ? { ...context, originModulePath: anchor } : context;
  return upstream ? upstream(ctx, moduleName, platform) : ctx.resolveRequest(ctx, moduleName, platform);
};

module.exports = config;
