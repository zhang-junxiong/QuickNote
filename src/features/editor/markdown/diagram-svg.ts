const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const XLINK_NAMESPACE = "http://www.w3.org/1999/xlink";
const MAX_SVG_LENGTH = 2_000_000;

const svgElements = new Set([
  "svg",
  "g",
  "defs",
  "marker",
  "symbol",
  "use",
  "clipPath",
  "filter",
  "feDropShadow",
  "linearGradient",
  "radialGradient",
  "stop",
  "path",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polygon",
  "polyline",
  "text",
  "tspan",
  "textPath",
  "title",
  "desc",
  "style",
]);

const svgAttributes = new Set(
  [
    "id class style role aria-label aria-labelledby aria-describedby aria-hidden xmlns xmlns:xlink",
    "width height viewBox preserveAspectRatio x y x1 x2 y1 y2 cx cy fx fy r rx ry dx dy",
    "d points transform opacity fill fill-opacity fill-rule stroke stroke-width stroke-opacity",
    "stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit",
    "color font-family font-size font-style font-weight text-anchor textLength lengthAdjust",
    "paint-order clip-path filter dominant-baseline alignment-baseline baseline-shift",
    "marker-start marker-mid marker-end markerHeight markerWidth markerUnits refX refY orient",
    "gradientTransform gradientUnits spreadMethod offset stop-color stop-opacity startOffset",
    "filterUnits primitiveUnits stdDeviation flood-color flood-opacity",
  ].flatMap((names) => names.split(" ")),
);

const cssFunctions = new Set([
  "rgb",
  "rgba",
  "hsl",
  "hsla",
  "calc",
  "min",
  "max",
  "clamp",
  "var",
  "translate",
  "translatex",
  "translatey",
  "scale",
  "scalex",
  "scaley",
  "rotate",
  "skew",
  "skewx",
  "skewy",
  "matrix",
  "drop-shadow",
  "not",
  "is",
  "where",
  "nth-child",
  "nth-of-type",
]);

const localFragment = /^#[\w.:-]+$/;

function safeCss(value: string): boolean {
  // Block CSS escapes, comments and all at-rules, which can hide imports or remote fonts.
  if (/[\\@]|\/\*/.test(value)) return false;
  const withoutLocalReferences = value.replace(/\burl\s*\(\s*(["']?)(#[\w.:-]+)\1\s*\)/gi, "");
  return Array.from(withoutLocalReferences.matchAll(/([\w-]+)\s*\(/g)).every((match) =>
    cssFunctions.has(match[1]?.toLowerCase() ?? ""),
  );
}

function sanitizeStyleSheet(css: string, diagramId: string): string {
  if (!/^[\w-]+$/.test(diagramId) || css.includes("\\") || /@import\b/i.test(css)) return "";

  // A detached stylesheet parses CSS without applying it or requesting its resources.
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  const scope = `#${diagramId}`;
  const output: string[] = [];
  for (const rule of sheet.cssRules) {
    if (!(rule instanceof CSSStyleRule) || !safeCss(rule.cssText)) continue;
    const scoped = rule.selectorText.split(",").every((part) => {
      const selector = part.trim();
      return (
        (selector === scope || /[\s.#>:[\]]/.test(selector[scope.length] ?? "")) &&
        selector.startsWith(scope) &&
        !/[+~]/.test(selector)
      );
    });
    if (scoped) output.push(rule.cssText);
  }
  return output.join("\n");
}

/** Allow only inert SVG shapes, text, internal references, and app-supported diagram styling. */
export function sanitizeMermaidSvg(markup: string): string | null {
  if (markup.length > MAX_SVG_LENGTH || markup.includes("<!DOCTYPE")) return null;
  const svg = new DOMParser().parseFromString(markup, "image/svg+xml").documentElement;
  if (svg.localName !== "svg" || svg.namespaceURI !== SVG_NAMESPACE) return null;

  for (const element of [svg, ...svg.querySelectorAll("*")]) {
    if (element.namespaceURI !== SVG_NAMESPACE || !svgElements.has(element.localName)) {
      element.remove();
      continue;
    }

    if (element.localName === "style") {
      const css = sanitizeStyleSheet(element.textContent ?? "", svg.id);
      if (css) element.textContent = css;
      else element.remove();
    }

    for (const attribute of [...element.attributes]) {
      const localLink =
        (attribute.name === "href" ||
          (attribute.name === "xlink:href" && attribute.namespaceURI === XLINK_NAMESPACE)) &&
        localFragment.test(attribute.value);
      if (localLink) continue;

      const allowed =
        svgAttributes.has(attribute.name) &&
        (!attribute.namespaceURI || attribute.namespaceURI === "http://www.w3.org/2000/xmlns/") &&
        (attribute.name.startsWith("aria-") || attribute.name === "id" || safeCss(attribute.value));
      if (!allowed) element.removeAttributeNode(attribute);
    }
  }

  return new XMLSerializer().serializeToString(svg);
}
