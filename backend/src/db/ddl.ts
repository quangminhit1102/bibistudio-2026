/** Omit MySQL's inherited COLLATE spelling, retaining explicit CHARACTER SET clauses. */
export function omitInheritedColumnCollations(ddl: string): string {
  const defaults =
    /\n\) ENGINE=\w+(?: AUTO_INCREMENT=\d+)? DEFAULT CHARSET=(\w+) COLLATE=(\w+)(?=[ ;\n]|$)/.exec(
      ddl,
    );
  if (!defaults) return ddl;
  return ddl.replace(
    /^(\s+`(?:``|[^`])+`\s+(?:char\(\d+\)|varchar\(\d+\)|(?:tiny|medium|long)?text|(?:enum|set)\((?:'(?:[^'\\]|\\.|'')*',?)+\))) COLLATE (\w+)(?=[\s,])/gm,
    (original, column, collation) => (collation === defaults[2] ? column : original),
  );
}
