import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript-compiler-api";

/**
 * What the files the sharing server runs import from files that its contract does not cover, and the file each name comes
 * from in the end. Such a file (an `index.ts` that hands names on) has no code of its own in the server's bundle, so
 * `GET /contract` has no hash of it: handing a name on from another file changes what runs, with every hash the same
 * (`formal/shared-sync`, Bugs.lean `barrel_outside_contract_drifts`).
 *
 * The key is `<contract file> <- <name>`, the value `<file it is defined in>#<name there>`.
 */
export function namesFromOutsideContract(root: string, contract: readonly string[]): Record<string, string> {
  const inContract = new Set(contract);
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.Latest, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    noLib: true, types: [], noEmit: true, jsx: ts.JsxEmit.Preserve, allowJs: false,
  };
  const local = (name: string) => path.relative(root, name).split(path.sep).join("/");
  // Only this repository's own files: packages have no part in the question, and are slow to read.
  const resolve = (specifier: string, from: string): ts.ResolvedModuleFull | undefined => {
    const base = specifier.startsWith("@/") ? path.join(root, "src", specifier.slice(2)) : specifier.startsWith(".") ? path.resolve(path.dirname(from), specifier) : undefined;
    const found = base && [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")]
      .find((file) => /\.tsx?$/u.test(file) && existsSync(file) && statSync(file).isFile());
    return found ? { resolvedFileName: found, extension: found.endsWith("x") ? ts.Extension.Tsx : ts.Extension.Ts, isExternalLibraryImport: false } : undefined;
  };
  const host = ts.createCompilerHost(options);
  host.readFile = (file) => existsSync(file) ? readFileSync(file, "utf8") : undefined;
  host.resolveModuleNameLiterals = (literals, from) => literals.map(({ text }) => ({ resolvedModule: resolve(text, from) }));
  const program = ts.createProgram(contract.map((file) => path.join(root, file)), options, host);
  const checker = program.getTypeChecker();

  const found: Record<string, string> = {};
  for (const file of contract) {
    const source = program.getSourceFile(path.join(root, file));
    if (!source) throw new Error(`契約のファイルがありません: ${file}`);
    const pin = (name: string, symbol: ts.Symbol) => {
      const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
      const declaration = target.declarations?.[0];
      if (!declaration) throw new Error(`${file} が読み込む ${name} の元を見つけられません`);
      // A type leaves nothing to run.
      if (!(target.flags & ts.SymbolFlags.Value)) return;
      found[`${file} <- ${name}`] = `${local(declaration.getSourceFile().fileName)}#${target.name}`;
    };
    const visit = (node: ts.Node): void => {
      const from = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier
        : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0] : undefined;
      const imported = from && ts.isStringLiteralLike(from) ? resolve(from.text, source.fileName) : undefined;
      if (!imported || inContract.has(local(imported.resolvedFileName))) return ts.forEachChild(node, visit);
      const outside = local(imported.resolvedFileName);
      const every = () => {
        const symbol = checker.getSymbolAtLocation(from!);
        for (const exported of symbol ? checker.getExportsOfModule(symbol) : []) pin(`${outside}#${exported.name}`, exported);
      };
      if (ts.isImportDeclaration(node)) {
        const clause = node.importClause;
        // `import "./x"` runs x for what it does.
        if (!clause) found[`${file} <- ${outside}`] = outside;
        else if (!clause.isTypeOnly) {
          if (clause.name) pin(`${outside}#default`, checker.getSymbolAtLocation(clause.name)!);
          if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) every();
          else if (clause.namedBindings) for (const element of (clause.namedBindings as ts.NamedImports).elements)
            if (!element.isTypeOnly) pin(`${outside}#${(element.propertyName ?? element.name).text}`, checker.getSymbolAtLocation(element.name)!);
        }
      } else if (ts.isExportDeclaration(node)) {
        if (node.isTypeOnly) return;
        if (node.exportClause && ts.isNamedExports(node.exportClause)) {
          for (const element of node.exportClause.elements)
            if (!element.isTypeOnly) pin(`${outside}#${(element.propertyName ?? element.name).text}`, checker.getSymbolAtLocation(element.name)!);
        } else every();
      } else every();
    };
    visit(source);
  }
  return Object.fromEntries(Object.entries(found).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** The statements of a file that run when it is loaded and are no declaration, import or export. */
export function statementsAtLoad(source: string): string[] {
  const file = ts.createSourceFile("source.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  return file.statements.filter((statement) => !(ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement) || ts.isExportAssignment(statement)
    || ts.isVariableStatement(statement) || ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isEnumDeclaration(statement)
    || ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement) || ts.isModuleDeclaration(statement))).map((statement) => statement.getText(file));
}
