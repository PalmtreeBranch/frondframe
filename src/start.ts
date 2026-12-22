import path from "node:path";
import { fileURLToPath } from "node:url";

/** The file that runs when somebody starts this copy of FrondFrame. */
const CLI = fileURLToPath(new URL("./cli.js", import.meta.url));

/** Put there by npm. Everything else is a copy of the repository. */
const byNpm = (file: string): boolean => /[\\/]node_modules[\\/]/.test(file);

/** In quotes, a Windows path also survives Git Bash, which takes a bare backslash for something else. */
const quoted = (word: string): string => (/^[\w./:@~+-]+$/.test(word) ? word : `"${word}"`);

/** What to type to start this copy again. `ran` is the file that was started, which is a link when `frondframe` is a command. */
export const startCommand = (cli = CLI, ran = process.argv[1] ?? ""): string => {
  if (path.basename(ran) === "frondframe" && !byNpm(ran)) return "frondframe";
  return byNpm(cli) ? "npx frondframe" : `node ${quoted(cli)}`;
};

/** How an assistant starts the server, as MCP settings have it. */
export const serverCommand = (cli = CLI): { command: string; args: string[] } =>
  byNpm(cli) ? { command: "npx", args: ["-y", "frondframe", "mcp"] } : { command: "node", args: [cli, "mcp"] };

/** The same for a command line. */
export const serverLine = (cli = CLI): string => {
  const { command, args } = serverCommand(cli);
  return [command, ...args.map(quoted)].join(" ");
};

export const updateAdvice = (cli = CLI): string =>
  byNpm(cli) ? "Update FrondFrame: npx -y frondframe@latest" : `Update FrondFrame: run git pull and npm ci in ${path.dirname(path.dirname(cli))}`;
