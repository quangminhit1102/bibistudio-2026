declare module "saxen" {
  type Decode = (text: string) => string;
  export class Parser {
    constructor();
    ns(namespaces: Record<string, string>): this;
    on(
      event: "openTag",
      listener: (
        name: string,
        attrs: () => Record<string, string>,
        decode: Decode,
        selfClosing: boolean,
      ) => void,
    ): this;
    on(event: "closeTag", listener: (name: string) => void): this;
    on(event: "text", listener: (text: string, decode: Decode) => void): this;
    on(event: "cdata", listener: (text: string) => void): this;
    on(event: "error" | "warn", listener: (error: Error) => void): this;
    on(event: "attention", listener: (text: string) => void): this;
    parse(xml: string): Error | undefined;
  }
}
