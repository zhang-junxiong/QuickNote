import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";

const aliases = new Map([["py", "python"]]);
export const plainCodeFenceAliases = ["text", "plaintext", "txt", "plain"];

export function isPlainCodeFenceLanguage(tag: string): boolean {
  return !tag || plainCodeFenceAliases.includes(tag.toLowerCase());
}

export function codeFenceLanguage(tag: string, fuzzy = false): LanguageDescription | null {
  if (isPlainCodeFenceLanguage(tag)) return null;
  const name = tag.toLowerCase();
  return LanguageDescription.matchLanguageName(languages, aliases.get(name) ?? name, fuzzy);
}

export function codeFenceLanguageAliases(language: LanguageDescription): string[] {
  const name = language.name.toLowerCase();
  return [
    name,
    ...language.alias,
    ...Array.from(aliases).flatMap(([alias, target]) => (target === name ? [alias] : [])),
  ];
}
