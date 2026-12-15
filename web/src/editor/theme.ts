// Editor colors: the chrome follows the app's CSS variables, the syntax colors have a light and a dark palette.

import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";

const palette = {
  light: {
    keyword: "#8250df",
    definition: "#953800",
    variable: "#1f2328",
    type: "#0550ae",
    setting: "#116329",
    string: "#0a3069",
    quoted: "#0a7a6b",
    number: "#b35900",
    comment: "#6e7781",
    operator: "#cf222e",
    atom: "#0550ae",
    punct: "#57606a",
  },
  dark: {
    keyword: "#c678dd",
    definition: "#e5c07b",
    variable: "#e6e8eb",
    type: "#61afef",
    setting: "#7ee787",
    string: "#a5d6ff",
    quoted: "#56b6c2",
    number: "#d19a66",
    comment: "#7f848e",
    operator: "#ff7b72",
    atom: "#79c0ff",
    punct: "#9aa1ab",
  },
};

function highlight(mode: "light" | "dark") {
  const c = palette[mode];
  return HighlightStyle.define([
    { tag: t.keyword, color: c.keyword, fontWeight: "600" },
    { tag: t.definition(t.variableName), color: c.definition },
    { tag: t.variableName, color: c.variable },
    { tag: t.typeName, color: c.type },
    { tag: t.propertyName, color: c.setting },
    { tag: t.string, color: c.string },
    { tag: t.special(t.string), color: c.quoted },
    { tag: [t.number, t.color], color: c.number },
    { tag: t.comment, color: c.comment, fontStyle: "italic" },
    { tag: t.operator, color: c.operator, fontWeight: "600" },
    { tag: t.atom, color: c.atom },
    { tag: [t.bracket, t.punctuation], color: c.punct },
  ]);
}

const chrome = (dark: boolean) =>
  EditorView.theme(
    {
      "&": { height: "100%", color: "var(--foreground)", backgroundColor: "var(--background)", fontSize: "12.5px" },
      "&.cm-focused": { outline: "none" },
      ".cm-scroller": { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace', lineHeight: "1.5" },
      ".cm-content": { caretColor: "var(--foreground)" },
      ".cm-cursor": { borderLeftColor: "var(--foreground)" },
      ".cm-gutters": { backgroundColor: "var(--card)", color: "var(--muted-foreground)", borderRight: "1px solid var(--border)" },
      ".cm-activeLine": { backgroundColor: dark ? "#ffffff0a" : "#0000000a" },
      ".cm-activeLineGutter": { backgroundColor: "var(--accent)", color: "var(--foreground)" },
      "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
        backgroundColor: dark ? "#3a5a8c80" : "#b6d0fa80",
      },
      ".cm-selectionMatch": { backgroundColor: dark ? "#ffffff1a" : "#ffe08a66" },
      "&.cm-focused .cm-matchingBracket": { backgroundColor: dark ? "#3a5a8c" : "#b6d0fa", outline: "none" },
      ".cm-foldPlaceholder": { backgroundColor: "var(--accent)", border: "none", color: "var(--muted-foreground)" },
      ".cm-panels": { backgroundColor: "var(--card)", color: "var(--foreground)", borderColor: "var(--border)" },
      ".cm-panels input, .cm-panels button": { backgroundColor: "var(--background)", color: "var(--foreground)", border: "1px solid var(--border)", borderRadius: "4px" },
      ".cm-tooltip": { backgroundColor: "var(--card)", color: "var(--foreground)", border: "1px solid var(--border)", borderRadius: "5px" },
      ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "var(--selected)", color: "var(--foreground)" },
      ".cm-completionDetail": { color: "var(--muted-foreground)", fontStyle: "normal", marginLeft: "1em" },
      ".cm-lintRange-error": { backgroundImage: "none", textDecoration: "underline wavy #e5484d", textDecorationSkipInk: "none" },
      ".cm-lintRange-warning": { backgroundImage: "none", textDecoration: "underline wavy #d4a017", textDecorationSkipInk: "none" },
      ".cm-table-hl": { backgroundColor: dark ? "#5b9bff33" : "#2f6feb26", borderRadius: "2px", boxShadow: "0 0 0 1px var(--primary)" },
    },
    { dark },
  );

export const editorTheme = (mode: "light" | "dark"): Extension => [chrome(mode === "dark"), syntaxHighlighting(highlight(mode))];
