// Keep tooling on the TypeScript 5.9.3 Compiler API it uses. Workspace tsc
// commands use TypeScript 7 as specified in their manifests; pnpm would bind
// the tooling peers to that different API without this hook.
module.exports = {
  hooks: {
    readPackage(pkg) {
      const tooling = pkg.name?.startsWith("@typescript-eslint/")
        || ["typescript-eslint", "eslint-config-next", "ts-api-utils"].includes(pkg.name);
      if (tooling && pkg.peerDependencies?.typescript) {
        pkg.dependencies = { ...pkg.dependencies, typescript: "5.9.3" };
        delete pkg.peerDependencies.typescript;
      }
      return pkg;
    },
  },
};
