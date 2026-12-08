import type {} from "mdast-util-math";
import type { Code, State, Tokenizer } from "micromark-util-types";
import type {} from "remark-parse";
import type { Processor } from "unified";

declare module "micromark-util-types" {
  interface TokenTypeMap {
    latexDelimitedMath: "latexDelimitedMath";
    latexMathData: "latexMathData";
    latexLineEnding: "latexLineEnding";
  }
}

const backslash = "\\".charCodeAt(0);
const openParen = "(".charCodeAt(0);
const openBracket = "[".charCodeAt(0);
const closeParen = ")".charCodeAt(0);
const closeBracket = "]".charCodeAt(0);

function isLineEnding(code: number) {
  // Micromark uses -5, -4 and -3 for CR, LF and CRLF.
  return code >= -5 && code <= -3;
}

const tokenizeLatex: Tokenizer = (effects, ok, nok) => {
  let opener: number;
  let closer: number;

  return start;

  function start(code: Code): State {
    effects.enter("latexDelimitedMath");
    effects.enter("latexMathData");
    effects.consume(code);
    return open;
  }

  function open(code: Code) {
    if (code !== openParen && code !== openBracket) return nok(code);
    opener = code;
    closer = code === openParen ? closeParen : closeBracket;
    effects.consume(code);
    return inside;
  }

  function inside(code: Code): State | undefined {
    if (code === null) return nok(code);
    if (isLineEnding(code)) {
      effects.exit("latexMathData");
      return betweenLines(code);
    }
    effects.consume(code);
    return code === backslash ? escaped : inside;
  }

  function betweenLines(code: Code) {
    if (code === null) return nok(code);
    if (!isLineEnding(code)) {
      effects.enter("latexMathData");
      return inside(code);
    }
    effects.enter("latexLineEnding");
    effects.consume(code);
    effects.exit("latexLineEnding");
    return betweenLines;
  }

  function escaped(code: Code) {
    // Stop at another opener so unfinished formulas don't swallow the next one.
    if (code === null || code === opener) return nok(code);
    if (code !== closer && code !== backslash) return inside(code);
    effects.consume(code);
    if (code === backslash) return inside;
    effects.exit("latexMathData");
    effects.exit("latexDelimitedMath");
    return ok;
  }
};

export function remarkLatexDelimiters(this: Processor) {
  const data = this.data();

  // Parse alongside the existing math syntax so Markdown code and escapes are respected.
  (data.micromarkExtensions ??= []).push({
    text: { [backslash]: { tokenize: tokenizeLatex } },
  });
  (data.fromMarkdownExtensions ??= []).push({
    enter: {
      latexDelimitedMath(token) {
        const source = this.sliceSerialize(token);
        const value = source.slice(2, -2).trim();
        const display = source.charCodeAt(1) === openBracket;
        this.enter({
          type: "inlineMath",
          value,
          data: {
            hName: "code",
            hProperties: { className: [display ? "math-display" : "math-inline"] },
            hChildren: [{ type: "text", value }],
          },
        }, token);
      },
    },
    exit: {
      latexDelimitedMath(token) {
        this.exit(token);
      },
    },
  });
}
