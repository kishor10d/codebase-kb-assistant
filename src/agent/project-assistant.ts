import { settings } from "../config/settings.js";
import { loadProjectProfile, type ProjectProfile } from "../config/project-profile.js";
import type { ProjectConfig } from "../config/projects.js";
import { generateJson } from "../llm/llm-service.js";
import {
    generateGroundedAnswer,
    hasRelevantContext,
    retrieveForProject,
    type RAGSource
} from "../rag/rag-service.js";
import { debug } from "../utils/logger.js";
import {
    buildRouterSystemPrompt,
    buildRouterUserPrompt,
    greetingReply,
    notFoundReply,
    refusalReply,
    ROUTER_SCHEMA,
    unclearReply,
    type RouterDecision,
    type RouterIntent
} from "./prompts.js";

/**
 * - answer:        grounded answer with citations
 * - clarification: the assistant needs more detail and asks the user
 * - not_found:     the knowledge base has nothing on this
 * - refusal:       the question is not about the project
 * - greeting:      hello / what can you do
 */
export type ReplyKind = "answer" | "clarification" | "not_found" | "refusal" | "greeting";

export interface AssistantReply {
    kind: ReplyKind;
    text: string;
    // The question that was actually searched, after resolving follow-ups.
    standaloneQuestion: string;
    intent: RouterIntent;
    sources: RAGSource[];
    citedSources: RAGSource[];
    // True when `text` was already delivered through onToken.
    streamed: boolean;
    topVectorScore?: number;
}

export interface AskOptions {
    onToken?: (token: string) => void;
    // Called with the sources the answer will be based on, before it streams.
    onSources?: (sources: RAGSource[]) => void;
    // Called when the assistant moves to a new step (for progress display).
    onStatus?: (status: string) => void;
    // Aborting stops the work; the turn is then not added to the history.
    signal?: AbortSignal;
}

interface ChatTurn {
    role: "user" | "assistant";
    content: string;
}

const MAX_HISTORY_CHARS_PER_TURN = 600;

// Words that carry no topic on their own.
const FILLER_WORDS = new Set([
    "a", "an", "the", "it", "its", "this", "that", "these", "those", "they", "them",
    "explain", "tell", "me", "more", "about", "describe", "show", "details", "detail",
    "how", "does", "do", "did", "is", "are", "was", "work", "works", "working",
    "what", "why", "where", "when", "which", "please", "ok", "okay", "so", "and",
    "then", "again", "can", "could", "you", "same", "thing", "one", "there", "here",
    "of", "to", "in", "on", "for", "with", "go", "on", "continue", "elaborate"
]);

/**
 * True when a message has no topic word at all, e.g. "explain it" or
 * "how does that work?".
 */
export function isVagueMessage(message: string): boolean {
    const words = message.toLowerCase().match(/[a-z0-9_.-]+/g) ?? [];

    return words.length > 0 && words.every((word) => FILLER_WORDS.has(word));
}

export class NotIndexedError extends Error {
    constructor(project: ProjectConfig) {
        super(
            `Project "${project.id}" has not been indexed yet. ` +
                `Run: pnpm ingest --project ${project.id}`
        );
    }
}

export class ProjectAssistant {
    readonly project: ProjectConfig;
    readonly profile: ProjectProfile;

    private history: ChatTurn[] = [];

    constructor(project: ProjectConfig) {
        const profile = loadProjectProfile(project);

        if (!profile) {
            throw new NotIndexedError(project);
        }

        this.project = project;
        this.profile = profile;
    }

    reset(): void {
        this.history = [];
    }

    getHistory(): readonly ChatTurn[] {
        return this.history;
    }

    async ask(message: string, options: AskOptions = {}): Promise<AssistantReply> {
        const userMessage = message.trim();

        if (!userMessage) {
            throw new Error("Message cannot be empty.");
        }

        options.onStatus?.("Understanding the question");
        const route = await this.route(userMessage, options.signal);

        debug("Router decision:", route);

        const reply = await this.handle(route, options);

        options.signal?.throwIfAborted();

        this.remember(userMessage, reply.text);

        return reply;
    }

    private async handle(route: RouterDecision, options: AskOptions): Promise<AssistantReply> {
        const question = route.standalone_question;

        const base = {
            standaloneQuestion: question,
            intent: route.intent,
            sources: [] as RAGSource[],
            citedSources: [] as RAGSource[],
            streamed: false
        };

        if (route.intent === "greeting") {
            return { ...base, kind: "greeting", text: greetingReply(this.profile) };
        }

        if (route.intent === "unclear") {
            return {
                ...base,
                kind: "clarification",
                text: route.clarifying_question || unclearReply()
            };
        }

        options.onStatus?.("Searching the knowledge base");
        const retrieval = await retrieveForProject(question, this.project);

        debug(
            `Intent=${route.intent}, top vector score=${retrieval.topVectorScore.toFixed(3)}`
        );

        // Router mistakes on a small model are common; only refuse when the
        // knowledge base also has no strong match.
        if (
            route.intent === "off_topic" &&
            retrieval.topVectorScore < settings.offTopicOverride
        ) {
            return {
                ...base,
                kind: "refusal",
                text: refusalReply(this.profile),
                topVectorScore: retrieval.topVectorScore
            };
        }

        if (!hasRelevantContext(retrieval)) {
            return {
                ...base,
                kind: "not_found",
                text: notFoundReply(this.profile, question),
                topVectorScore: retrieval.topVectorScore
            };
        }

        options.onStatus?.("Writing the answer");
        const answer = await generateGroundedAnswer(question, retrieval, this.profile, {
            onToken: options.onToken,
            onSources: options.onSources,
            signal: options.signal
        });

        const common = {
            ...base,
            sources: answer.sources,
            citedSources: answer.citedSources,
            topVectorScore: retrieval.topVectorScore
        };

        if (answer.status === "not_found") {
            return { ...common, kind: "not_found", text: notFoundReply(this.profile, question) };
        }

        if (answer.status === "needs_clarification") {
            return {
                ...common,
                kind: "clarification",
                text: answer.text || unclearReply()
            };
        }

        return { ...common, kind: "answer", text: answer.text, streamed: answer.streamed };
    }

    private async route(message: string, signal?: AbortSignal): Promise<RouterDecision> {
        const firstMessage = this.history.length === 0;

        // "explain it", "how does that work?" with nothing earlier to refer
        // to: ask, instead of letting a small model invent a topic.
        if (firstMessage && isVagueMessage(message)) {
            return { standalone_question: message, intent: "unclear", clarifying_question: "" };
        }

        const history = this.history.slice(-settings.historyMessages).map((turn) => ({
            role: turn.role,
            content:
                turn.content.length > MAX_HISTORY_CHARS_PER_TURN
                    ? `${turn.content.slice(0, MAX_HISTORY_CHARS_PER_TURN)}...`
                    : turn.content
        }));

        try {
            const decision = await generateJson<RouterDecision>(
                [
                    { role: "system", content: buildRouterSystemPrompt(this.profile) },
                    { role: "user", content: buildRouterUserPrompt(history, message) }
                ],
                ROUTER_SCHEMA as unknown as Record<string, unknown>,
                // Same num_ctx as the answer step: Ollama reloads the model whenever
                // num_ctx changes, which costs far more than the larger context.
                { maxTokens: 300, signal }
            );

            const intents: RouterIntent[] = ["project", "greeting", "off_topic", "unclear"];

            return {
                // With no earlier turns there is nothing to resolve, and the
                // user's own wording retrieves better than a paraphrase.
                standalone_question: firstMessage
                    ? message
                    : decision.standalone_question?.trim() || message,
                intent: intents.includes(decision.intent) ? decision.intent : "project",
                clarifying_question: decision.clarifying_question?.trim() ?? ""
            };
        } catch (error) {
            if (signal?.aborted) {
                throw error;
            }

            // If routing fails, fall back to treating it as a project question:
            // retrieval gating and the grounded answer still apply.
            debug("Router failed, falling back to project intent:", error);

            return { standalone_question: message, intent: "project", clarifying_question: "" };
        }
    }

    private remember(userMessage: string, assistantText: string): void {
        this.history.push({ role: "user", content: userMessage });
        this.history.push({ role: "assistant", content: assistantText });

        // Keep memory bounded.
        const maxTurns = settings.historyMessages * 2;
        if (this.history.length > maxTurns) {
            this.history = this.history.slice(-maxTurns);
        }
    }
}
