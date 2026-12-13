/** Omit redundant column clauses so MySQL restores the original inherited defaults. */
export function omitInheritedColumnCollations(ddl: string): string {
  const defaults =
    /\n\) ENGINE=\w+(?: AUTO_INCREMENT=\d+)? DEFAULT CHARSET=(\w+) COLLATE=(\w+)(?=[ ;\n]|$)/.exec(
      ddl,
    );
  if (!defaults) return ddl;
  return ddl.replace(
    /^(\s+`(?:``|[^`])+`\s+(?:char\(\d+\)|varchar\(\d+\)|(?:tiny|medium|long)?text|(?:enum|set)\((?:'(?:[^'\\]|\\.|'')*',?)+\)))(?: CHARACTER SET (\w+))? COLLATE (\w+)(?=[\s,])/gm,
    (original, column, charset, collation) =>
      (charset === undefined || charset === defaults[1]) && collation === defaults[2]
        ? column
        : original,
  );
}
