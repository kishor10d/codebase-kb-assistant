import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

import {
    ProjectAssistant,
    type AssistantReply
} from "../agent/project-assistant.js";
import { getProject, listProjects, projectIdFromArgs } from "../config/projects.js";
import type { RAGSource } from "../rag/rag-service.js";
import { isDebug, setDebug } from "../utils/logger.js";

const color = {
    dim: (text: string) => `\x1b[2m${text}\x1b[0m`,
    bold: (text: string) => `\x1b[1m${text}\x1b[0m`,
    cyan: (text: string) => `\x1b[36m${text}\x1b[0m`,
    yellow: (text: string) => `\x1b[33m${text}\x1b[0m`,
    red: (text: string) => `\x1b[31m${text}\x1b[0m`
};

const HELP = `Commands:
  /help              show this help
  /sources           show every source retrieved for the last answer
  /reset             forget the conversation
  /projects          list configured projects
  /project <id>      switch to another project
  /debug             toggle retrieval diagnostics
  /exit              quit`;

function formatSource(source: RAGSource): string {
    return `[${source.index}] ${source.filePath}:${source.startLine}-${source.endLine}  ${color.dim(source.chunkName)}`;
}

function printReply(reply: AssistantReply): void {
    if (!reply.streamed) {
        const text = reply.kind === "answer" ? reply.text : color.yellow(reply.text);
        output.write(text);
    }

    output.write("\n");

    if (reply.kind === "answer") {
        const shown = reply.citedSources.length > 0 ? reply.citedSources : reply.sources.slice(0, 3);
        const label = reply.citedSources.length > 0 ? "Sources" : "Related sources (none cited)";

        output.write(`\n${color.dim(label + ":")}\n`);
        shown.forEach((source) => output.write(`  ${formatSource(source)}\n`));
    }

    if (isDebug()) {
        output.write(
            color.dim(
                `\n(intent: ${reply.intent}, kind: ${reply.kind}, searched: "${reply.standaloneQuestion}"` +
                    (reply.topVectorScore !== undefined
                        ? `, top score: ${reply.topVectorScore.toFixed(3)})`
                        : ")")
            ) + "\n"
        );
    }
}

function createAssistant(projectId?: string): ProjectAssistant {
    const assistant = new ProjectAssistant(getProject(projectId));

    output.write(
        `\n${color.bold(assistant.profile.name)} knowledge-base assistant ` +
            color.dim(`(${assistant.profile.chunkCount} chunks, indexed ${assistant.profile.indexedAt.slice(0, 10)})`) +
            "\n" +
            color.dim("Ask about this project. Type /help for commands.") +
            "\n"
    );

    return assistant;
}

async function main(): Promise<void> {
    let assistant = createAssistant(projectIdFromArgs());
    let lastReply: AssistantReply | null = null;

    const rl = readline.createInterface({ input, output });

    rl.on("SIGINT", () => {
        output.write("\n");
        rl.close();
        process.exit(0);
    });

    while (true) {
        let line: string;

        try {
            line = (await rl.question(`\n${color.cyan("you ›")} `)).trim();
        } catch {
            break; // Input closed (Ctrl+D / end of piped input).
        }

        if (!line) {
            continue;
        }

        if (line.startsWith("/")) {
            const [command, ...rest] = line.split(/\s+/);

            switch (command) {
                case "/exit":
                case "/quit":
                    rl.close();
                    return;

                case "/help":
                    output.write(`${HELP}\n`);
                    break;

                case "/reset":
                    assistant.reset();
                    lastReply = null;
                    output.write(color.dim("Conversation cleared.\n"));
                    break;

                case "/debug":
                    setDebug(!isDebug());
                    output.write(color.dim(`Debug ${isDebug() ? "on" : "off"}.\n`));
                    break;

                case "/sources":
                    if (!lastReply || lastReply.sources.length === 0) {
                        output.write(color.dim("No sources for the last reply.\n"));
                    } else {
                        lastReply.sources.forEach((source) =>
                            output.write(`  ${formatSource(source)}  ${color.dim(`score ${source.score.toFixed(4)}`)}\n`)
                        );
                    }
                    break;

                case "/projects":
                    listProjects().forEach((project) =>
                        output.write(
                            `  ${project.id === assistant.project.id ? "*" : " "} ${project.id}  ${color.dim(project.name)}\n`
                        )
                    );
                    break;

                case "/project":
                    try {
                        assistant = createAssistant(rest[0]);
                        lastReply = null;
                    } catch (error) {
                        output.write(color.red(`${error instanceof Error ? error.message : error}\n`));
                    }
                    break;

                default:
                    output.write(color.dim(`Unknown command ${command}. Type /help.\n`));
            }

            continue;
        }

        let statusShown = false;
        let streaming = false;

        try {
            output.write("\n");

            lastReply = await assistant.ask(line, {
                onStatus: (status) => {
                    output.write(`\r\x1b[2K${color.dim(status + "...")}`);
                    statusShown = true;
                },
                onToken: (token) => {
                    if (!streaming) {
                        output.write("\r\x1b[2K");
                        streaming = true;
                    }
                    output.write(token);
                }
            });

            if (statusShown && !streaming) {
                output.write("\r\x1b[2K");
            }

            printReply(lastReply);
        } catch (error) {
            output.write(`\r\x1b[2K${color.red(error instanceof Error ? error.message : String(error))}\n`);
        }
    }
}

main().catch((error: unknown) => {
    console.error(color.red(error instanceof Error ? error.message : String(error)));
    process.exitCode = 1;
});
