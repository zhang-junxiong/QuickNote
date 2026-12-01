export const PRINT_PAGE_BREAK = '<div style="page-break-after: always; break-after: page;"></div>';

const marker =
  /^ {0,3}<div[ \t]+style[ \t]*=[ \t]*(["'])([a-z:; \t-]+)\1[ \t]*>[ \t]*<\/div[ \t]*>[ \t]*$/i;
const allowedRule = /^(?:page-break-after[ \t]*:[ \t]*always|break-after[ \t]*:[ \t]*page)$/i;

/** Recognize the supported empty tag without interpreting arbitrary HTML or CSS. */
export function isPrintPageBreak(source: string): boolean {
  const match = marker.exec(source);
  if (!match || match[0].length !== source.length) return false;
  const rules = match[2]!.split(";").map((rule) => rule.trim());
  if (rules.at(-1) === "") rules.pop();
  return (
    rules.length > 0 &&
    rules.length <= 2 &&
    rules.every((rule) => allowedRule.test(rule)) &&
    new Set(rules.map((rule) => rule.toLowerCase().replace(/[ \t]/g, ""))).size === rules.length
  );
}
