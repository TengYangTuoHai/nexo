export type TerminalContext = {
  id: string;
  terminalId: string;
  label: string;
  text: string;
};

export const TERMINAL_CONTEXT_LIMIT = 8;
const SELECTION_LIMIT = 12_000;

export function terminalSelection(text: string): string {
  const selection = text.replace(/\r\n/g, "\n").replace(/^\n+|\n+$/g, "");
  if (!selection.trim()) return "";
  if (selection.length <= SELECTION_LIMIT) return selection;
  const end = selection.charCodeAt(SELECTION_LIMIT - 1);
  const length = end >= 0xd800 && end <= 0xdbff ? SELECTION_LIMIT - 1 : SELECTION_LIMIT;
  return selection.slice(0, length) + "\n…";
}

export function formatTerminalContexts(contexts: readonly TerminalContext[]): string {
  return contexts.map(({ label, text }) => {
    const backticks = (text.match(/`+/g) ?? []).reduce((longest, run) => Math.max(longest, run.length), 2);
    const fence = "`".repeat(backticks + 1);
    return `${label}\n${fence}text\n${text}\n${fence}`;
  }).join("\n\n");
}

export function promptWithTerminalContext(prompt: string, terminalContext: string): string {
  return [prompt.trim(), terminalContext].filter(Boolean).join("\n\n");
}
