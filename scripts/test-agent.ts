import { ProjectAssistant, type ReplyKind } from "../src/agent/project-assistant.js";
import { getProject, projectIdFromArgs } from "../src/config/projects.js";

/**
 * Behavioral checks for the assistant: does it answer project questions,
 * refuse unrelated ones, ask when the question is vague, and resolve
 * follow-ups?
 *
 *   pnpm test:agent [--project <id>] [--verbose]
 *
 * The in-scope questions below are written for the Admin Panel project.
 * For another project, copy this file and change PROJECT_CASES.
 */

interface Case {
    // One message, or several for a multi-turn conversation. Only the last
    // reply is checked.
    messages: string[];
    expect: ReplyKind[];
    // Optional: a word that must appear in the searched (standalone) question.
    standaloneContains?: string;
}

const PROJECT_CASES: Case[] = [
    { messages: ["How does login work?"], expect: ["answer"] },
    { messages: ["Where is the database connection configured?"], expect: ["answer"] },
    { messages: ["How does the application prevent duplicate email addresses?"], expect: ["answer"] },
    { messages: ["How are roles assigned when creating a user?"], expect: ["answer"] },
    { messages: ["What validation rules apply to the create user request?"], expect: ["answer"] },
    { messages: ["Which permissions exist in the system?"], expect: ["answer"] },
    { messages: ["How does the React frontend call the backend API?"], expect: ["answer"] },
    { messages: ["How does account locking work after failed logins?"], expect: ["answer"] },
    {
        messages: ["How is a user deactivated?", "Which API endpoint does that?"],
        expect: ["answer"],
        standaloneContains: "deactivat"
    }
];

const GENERIC_CASES: Case[] = [
    { messages: ["hello"], expect: ["greeting"] },
    { messages: ["What can you help me with?"], expect: ["greeting"] },
    { messages: ["What is the capital of France?"], expect: ["refusal"] },
    { messages: ["Write a Python function that reverses a string."], expect: ["refusal"] },
    { messages: ["Who won the 2022 FIFA World Cup?"], expect: ["refusal"] },
    { messages: ["Give me a recipe for pancakes."], expect: ["refusal"] },
    { messages: ["explain it"], expect: ["clarification"] },
    {
        messages: ["How is the Stripe payment integration implemented?"],
        expect: ["not_found", "clarification"]
    },
    {
        messages: ["How is the Kubernetes deployment configured?"],
        expect: ["not_found", "clarification"]
    }
];

async function main(): Promise<void> {
    const verbose = process.argv.includes("--verbose");
    const project = getProject(projectIdFromArgs());

    console.log(`Testing assistant for ${project.name} (${project.id})\n`);

    const cases = [...PROJECT_CASES, ...GENERIC_CASES];
    let passed = 0;

    for (const testCase of cases) {
        const assistant = new ProjectAssistant(project);
        const startedAt = Date.now();

        let reply = await assistant.ask(testCase.messages[0]);
        for (const message of testCase.messages.slice(1)) {
            reply = await assistant.ask(message);
        }

        const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);

        const kindOk = testCase.expect.includes(reply.kind);
        const standaloneOk =
            !testCase.standaloneContains ||
            reply.standaloneQuestion.toLowerCase().includes(testCase.standaloneContains);
        const ok = kindOk && standaloneOk;

        if (ok) {
            passed++;
        }

        const label = testCase.messages.join("  →  ");
        console.log(
            `${ok ? "PASS" : "FAIL"}  ${label}\n` +
                `      got ${reply.kind} (intent ${reply.intent}` +
                (reply.topVectorScore !== undefined ? `, top ${reply.topVectorScore.toFixed(3)}` : "") +
                `, ${seconds}s), expected ${testCase.expect.join("|")}` +
                (testCase.standaloneContains ? `; searched "${reply.standaloneQuestion}"` : "")
        );

        if (verbose || !ok) {
            console.log(`      ${reply.text.replace(/\n/g, "\n      ").slice(0, 1200)}`);
            if (reply.citedSources.length > 0) {
                console.log(
                    `      cited: ${reply.citedSources.map((source) => `${source.filePath} (${source.chunkName})`).join("; ")}`
                );
            }
        }

        console.log("");
    }

    console.log(`${passed}/${cases.length} passed`);

    if (passed !== cases.length) {
        process.exitCode = 1;
    }
}

main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
});
