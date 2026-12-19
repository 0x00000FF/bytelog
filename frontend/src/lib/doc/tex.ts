/**
 * TeX that defines macros (\def, \newcommand, \let …). A definition lets a few characters expand
 * into a huge equation, which costs the server seconds to minutes to render for every reader, so
 * equations are rendered without them. The API refuses them too (DocRules.DefinesMacros).
 */
const DEFINITION = /\\(?:def|gdef|edef|xdef|let|futurelet|global|long|newcommand|renewcommand|providecommand)(?![A-Za-z])/;

export const definesMacros = (tex: string) => DEFINITION.test(tex);

export const MACRO_MESSAGE = "Macro definitions (\\def, \\newcommand, \\let) are not supported";
