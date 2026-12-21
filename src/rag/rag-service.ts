import { settings } from "../config/settings.js";
import type { ProjectProfile } from "../config/project-profile.js";
import type { ProjectConfig } from "../config/projects.js";
import { generateResponse } from "../llm/llm-service.js";
import {
    retrieveRelevantChunks,
    type RetrievalResponse,
    type RetrievalResult
} from "../retrieval/retrieval-service.js";
import {
    buildAnswerSystemPrompt,
    buildAnswerUserPrompt,
    CLARIFY_MARKER,
    NOT_FOUND_MARKER
} from "../agent/prompts.js";
import { debug } from "../utils/logger.js";

export interface RAGSource {
    // Number used for [n] citations in the answer.
    index: number;
    fileName: string;
    filePath: string;
    chunkName: string;
    chunkType: string;
    startLine: number;
    endLine: number;
    score: number;
}

export type AnswerStatus = "answered" | "not_found" | "needs_clarification";

export interface GroundedAnswer {
    status: AnswerStatus;
    // The answer, or the clarifying question when status is needs_clarification.
    text: string;
    model: string;
    // Every source given to the LLM.
    sources: RAGSource[];
    // Sources the answer actually cites.
    citedSources: RAGSource[];
    // True when the answer text was already delivered through onToken.
    streamed: boolean;
}

export interface AnswerOptions {
    onToken?: (token: string) => void;
    // Called with the numbered sources before the answer is generated, so a
    // UI can link [n] citations while the answer streams.
    onSources?: (sources: RAGSource[]) => void;
    signal?: AbortSignal;
}

/**
 * Whether retrieval found anything worth giving to the LLM. A very weak best
 * match means the knowledge base does not cover the question.
 */
export function hasRelevantContext(retrieval: RetrievalResponse): boolean {
    return (
        retrieval.results.length > 0 &&
        (retrieval.topVectorScore >= settings.minRelevance ||
            retrieval.topStructuralBoost >= 25)
    );
}

export async function retrieveForProject(
    question: string,
    project: ProjectConfig
): Promise<RetrievalResponse> {
    return retrieveRelevantChunks(question, {
        collectionName: project.collection,
        limit: settings.topK
    });
}

function fenceLanguage(filePath: string): string {
    const extension = filePath.split(".").pop()?.toLowerCase() ?? "";
    const known: Record<string, string> = {
        ts: "ts", tsx: "tsx", js: "js", jsx: "jsx", json: "json", md: "md",
        sql: "sql", yml: "yaml", yaml: "yaml", css: "css", scss: "scss", html: "html"
    };
    return known[extension] ?? "";
}

/**
 * Numbered SOURCES block, kept under the context budget so Ollama never
 * truncates the prompt.
 */
export function buildSourcesBlock(
    results: RetrievalResult[],
    maxChars: number = settings.maxContextChars
): { text: string; sources: RAGSource[] } {

    const blocks: string[] = [];
    const sources: RAGSource[] = [];
    let used = 0;

    for (const result of results) {
        const index = sources.length + 1;
        const header = `[${index}] ${result.filePath} — ${result.chunkName} (${result.chunkType}, lines ${result.startLine}-${result.endLine})`;

        let content = result.content.trim();
        const remaining = maxChars - used - header.length;

        if (remaining < 300) {
            break;
        }

        if (content.length > remaining) {
            content = `${content.slice(0, remaining)}\n... (truncated)`;
        }

        blocks.push(`${header}\n\`\`\`${fenceLanguage(result.filePath)}\n${content}\n\`\`\``);
        used += header.length + content.length;

        sources.push({
            index,
            fileName: result.fileName,
            filePath: result.filePath,
            chunkName: result.chunkName,
            chunkType: result.chunkType,
            startLine: result.startLine,
            endLine: result.endLine,
            score: result.score
        });
    }

    return { text: blocks.join("\n\n"), sources };
}

const NOT_FOUND_PATTERN = /^\W*not[_ ]found\W*/i;
const CLARIFY_PATTERN = /^\W*clarify\s*:\s*/i;

/**
 * Passes tokens through to `onToken`, except when the reply begins with a
 * control marker (NOT_FOUND / CLARIFY:), which the caller turns into its own
 * message. Holds back only the first few characters until it can tell.
 */
function createMarkerAwareStream(onToken: (token: string) => void) {
    const markers = [NOT_FOUND_MARKER, "NOT FOUND", CLARIFY_MARKER];
    let buffer = "";
    let decided = false;
    let suppressed = false;

    return {
        push(token: string): void {
            if (decided) {
                if (!suppressed) {
                    onToken(token);
                }
                return;
            }

            buffer += token;

            const head = buffer.replace(/^[\s*_`#>]+/, "").toUpperCase();

            if (!head) {
                return;
            }

            if (markers.some((marker) => head.startsWith(marker))) {
                decided = true;
                suppressed = true;
                return;
            }

            if (markers.some((marker) => marker.startsWith(head))) {
                return;
            }

            decided = true;
            onToken(buffer.trimStart());
        },
        get streamedAnything(): boolean {
            return decided && !suppressed;
        }
    };
}

/**
 * Numbers cited as [1], [2][3], [1, 2] or [Source 1].
 */
export function extractCitations(text: string): number[] {
    const cited = new Set<number>();

    for (const match of text.matchAll(/\[(?:sources?\s*)?(\d+(?:\s*[,;]\s*(?:sources?\s*)?\d+)*)\]/gi)) {
        for (const number of match[1].match(/\d+/g) ?? []) {
            cited.add(Number(number));
        }
    }

    return [...cited].sort((a, b) => a - b);
}

/**
 * Answers a standalone question from already-retrieved project context.
 */
export async function generateGroundedAnswer(
    question: string,
    retrieval: RetrievalResponse,
    profile: ProjectProfile,
    options: AnswerOptions = {}
): Promise<GroundedAnswer> {

    const { text: sourcesBlock, sources } = buildSourcesBlock(retrieval.results);

    options.onSources?.(sources);

    const first = await runAnswer(question, sourcesBlock, sources, profile, true, options);

    // Small models often give up even when the sources clearly cover the
    // question. With a strong match, ask once more without the way out; the
    // retry must still cite sources, otherwise it counts as not found.
    if (
        first.status === "not_found" &&
        retrieval.topVectorScore >= settings.notFoundRetryScore
    ) {
        debug("NOT_FOUND despite a strong match; retrying without the NOT_FOUND option.");

        // Not streamed: an uncited retry is discarded, so it must not have
        // been shown already.
        const retry = await runAnswer(question, sourcesBlock, sources, profile, false, {
            signal: options.signal
        });

        if (retry.status === "answered" && retry.citedSources.length === 0) {
            return first;
        }

        return retry;
    }

    return first;
}

async function runAnswer(
    question: string,
    sourcesBlock: string,
    sources: RAGSource[],
    profile: ProjectProfile,
    allowNotFound: boolean,
    options: AnswerOptions
): Promise<GroundedAnswer> {

    const stream = options.onToken ? createMarkerAwareStream(options.onToken) : null;

    const llmResult = await generateResponse(
        [
            { role: "system", content: buildAnswerSystemPrompt(profile, { allowNotFound }) },
            { role: "user", content: buildAnswerUserPrompt(question, sourcesBlock) }
        ],
        {
            temperature: 0.1,
            onToken: stream ? (token) => stream.push(token) : undefined,
            signal: options.signal
        }
    );

    const raw = llmResult.content.trim();

    debug(`Answer prompt tokens: ${llmResult.promptTokens}, completion: ${llmResult.completionTokens}`);

    const base = {
        model: llmResult.model,
        sources,
        streamed: stream?.streamedAnything ?? false
    };

    if (NOT_FOUND_PATTERN.test(raw) && raw.replace(NOT_FOUND_PATTERN, "").trim().length < 40) {
        return { ...base, status: "not_found", text: "", citedSources: [] };
    }

    if (CLARIFY_PATTERN.test(raw)) {
        return {
            ...base,
            status: "needs_clarification",
            text: raw.replace(CLARIFY_PATTERN, "").trim(),
            citedSources: []
        };
    }

    const citedNumbers = new Set(extractCitations(raw));
    const citedSources = sources.filter((source) => citedNumbers.has(source.index));

    return { ...base, status: "answered", text: raw, citedSources };
}
