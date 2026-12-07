export function heroTitleLines(title: string) {
  return title.split("\n").map((line) => {
    const accent = /^\*.+\*$/.test(line);
    return { text: accent ? line.slice(1, -1) : line, accent };
  });
}
export function plainHeroTitle(title: string): string {
  return heroTitleLines(title)
    .map((line) => line.text)
    .join("\n");
}
