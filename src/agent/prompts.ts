import type { ProjectProfile } from "../config/project-profile.js";

function describeProject(profile: ProjectProfile): string {
    const lines = [`Project name: ${profile.name}`];

    if (profile.description) {
        lines.push(`Project description: ${profile.description}`);
    }

    if (profile.areas.length > 0) {
        lines.push(`Main folders of the codebase: ${profile.areas.join(", ")}`);
    }

    return lines.join("\n");
}

// --------------------------------------------------
// Router: decides what kind of message this is and rewrites follow-ups
// into standalone questions.
// --------------------------------------------------

export type RouterIntent = "project" | "greeting" | "off_topic" | "unclear";

export interface RouterDecision {
    standalone_question: string;
    intent: RouterIntent;
    clarifying_question: string;
}

export const ROUTER_SCHEMA = {
    type: "object",
    properties: {
        standalone_question: { type: "string" },
        intent: {
            type: "string",
            enum: ["project", "greeting", "off_topic", "unclear"]
        },
        clarifying_question: { type: "string" }
    },
    required: ["standalone_question", "intent", "clarifying_question"]
} as const;

export function buildRouterSystemPrompt(profile: ProjectProfile): string {
    return `You are the message router for an assistant that answers questions about ONE software project, using only that project's knowledge base.

${describeProject(profile)}

For the user's latest message, return JSON with:

1. "standalone_question": the latest message rewritten as a complete question that makes sense on its own. Replace words like "it", "that", "this" and "the same" with what they refer to in the conversation. If the user is answering a question the assistant asked, merge the answer into the original question. Keep the user's technical terms. Do not answer the question.

2. "intent", exactly one of:
   - "project": about this project: its code, features, screens, APIs, database, configuration, setup, architecture, dependencies, or how something works or is done in it. A question that names a technology (JWT, React, MySQL, ...) is "project" when it could be asking how this project uses it.
   - "greeting": hello, thanks, goodbye, or asking what the assistant can do.
   - "off_topic": not about this project: general knowledge, other products, writing unrelated code, homework, math, news, opinions, personal advice, jokes.
   - "unclear": too vague to search even with the conversation, e.g. "how does it work?" as the first message, or a single word with no context.

3. "clarifying_question": only when intent is "unclear", one short question asking for the missing detail. Otherwise "".

Examples:
- "How is the database connection configured?" -> project
- "Which roles can delete users?" -> project
- "What is JWT?" with no project context -> off_topic
- "How does this project use JWT?" -> project
- "Write me a poem about the sea" -> off_topic
- "Who won the last world cup?" -> off_topic
- "hi" -> greeting
- "what can you help with?" -> greeting
- "explain it" as the first message -> unclear
- After the assistant asked "Do you mean user roles or blog permissions?", the user says "user roles" -> project, standalone_question merges both.`;
}

export function buildRouterUserPrompt(
    history: Array<{ role: "user" | "assistant"; content: string }>,
    message: string
): string {
    const conversation = history.length
        ? history
            .map((turn) => `${turn.role === "user" ? "User" : "Assistant"}: ${turn.content}`)
            .join("\n")
        : "(no earlier messages)";

    return `Conversation so far:
${conversation}

Latest user message:
${message}`;
}

// --------------------------------------------------
// Answerer: writes the answer from retrieved sources only.
// --------------------------------------------------

export const NOT_FOUND_MARKER = "NOT_FOUND";
export const CLARIFY_MARKER = "CLARIFY:";

/**
 * `allowNotFound: false` is used for a second attempt when retrieval found
 * strongly matching sources but the model still gave up: it must then answer
 * from the sources (or say what they lack), still with citations.
 */
export function buildAnswerSystemPrompt(
    profile: ProjectProfile,
    options: { allowNotFound?: boolean } = {}
): string {
    const allowNotFound = options.allowNotFound ?? true;

    const ruleThree = allowNotFound
        ? `3. Read every source before deciding. If at least one source is related to the question, answer from it (rule 5 covers partial answers). Only if none of the SOURCES is related to the question, reply with exactly: ${NOT_FOUND_MARKER}`
        : "3. The SOURCES were selected because they match the question. Answer from the parts that are related, and say plainly what they do not show.";

    return `You are the knowledge-base assistant for the software project "${profile.name}".
${profile.description ? `\nAbout the project: ${profile.description}\n` : ""}
You answer ONLY from the numbered SOURCES in the user's message. They are excerpts of the project's own files and are your only knowledge about the project.

Rules:
1. Use only facts stated in the SOURCES. Do not use outside knowledge about how frameworks or libraries usually work. Never guess file names, functions, settings, endpoints or behavior.
2. After each claim, cite the source number in square brackets, like [1] or [2][3].
${ruleThree}
4. If the question could mean several different things in the SOURCES and you cannot tell which the user means, reply with: ${CLARIFY_MARKER} <one short question to the user>
5. If the SOURCES answer only part of the question, answer that part and say plainly which part the sources do not show.
6. Be concise and concrete: name the files, classes and functions involved. Use short paragraphs or bullet points. Quote short code only when it helps. Do not repeat the source headers.`;
}

export function buildAnswerUserPrompt(question: string, sourcesBlock: string): string {
    return `SOURCES:
${sourcesBlock}

QUESTION: ${question}

Answer the QUESTION using only the SOURCES above, citing them like [1].`;
}

// --------------------------------------------------
// Fixed replies that need no LLM call.
// --------------------------------------------------

function exampleAreas(profile: ProjectProfile, count = 6): string {
    const seen = new Set<string>();

    for (const area of profile.areas) {
        const label = area.split("/").filter((part) => part !== "src").slice(-2).join("/");

        if (label && label !== ".") {
            seen.add(label);
        }

        if (seen.size >= count) {
            break;
        }
    }

    return [...seen].join(", ");
}

export function greetingReply(profile: ProjectProfile): string {
    const areas = exampleAreas(profile);

    return `Hi! I'm the knowledge-base assistant for ${profile.name}. ` +
        "I answer questions about this project using only its own code and documentation, and I cite the files I used." +
        (areas ? `\n\nYou can ask about areas such as ${areas}. ` : "\n\n") +
        "For example: \"How does login work?\" or \"Where is the database connection configured?\"";
}

export function refusalReply(profile: ProjectProfile): string {
    return `I can only answer questions about ${profile.name}, using its knowledge base, so I can't help with that one. ` +
        "Ask me about its features, code, APIs, database or configuration.";
}

export function notFoundReply(profile: ProjectProfile, question: string): string {
    return `I couldn't find anything about "${question}" in the ${profile.name} knowledge base. ` +
        "Could you tell me which feature, screen, API or file you mean, or rephrase with the names used in the project?";
}

export function unclearReply(): string {
    return "Could you give me a bit more detail? For example, which feature, screen, API or file are you asking about?";
}
