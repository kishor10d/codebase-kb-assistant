import "dotenv/config";

function readNumber(name: string, fallback: number): number {
    const raw = process.env[name];

    if (raw === undefined || raw.trim() === "") {
        return fallback;
    }

    const value = Number(raw);

    if (!Number.isFinite(value)) {
        throw new Error(`${name} must be a number, received "${raw}".`);
    }

    return value;
}

function readString(name: string, fallback: string): string {
    const raw = process.env[name];

    return raw === undefined || raw.trim() === "" ? fallback : raw.trim();
}

/**
 * Reads a value where an empty string is meaningful (e.g. "no prefix").
 */
function readOptionalString(name: string, fallback: string): string {
    const raw = process.env[name];

    return raw === undefined ? fallback : raw;
}

const embeddingModel = readString("OLLAMA_EMBEDDING_MODEL", "nomic-embed-text");

// nomic-embed-text is trained with task prefixes. Without them retrieval
// quality drops noticeably. Other models get no prefix unless configured.
const usesNomicPrefixes = embeddingModel.toLowerCase().includes("nomic");

export const settings = {
    ollamaBaseUrl: readString("OLLAMA_BASE_URL", "http://localhost:11434"),
    llmModel: readString("OLLAMA_LLM_MODEL", "qwen2.5:3b"),
    embeddingModel,

    // Ollama silently truncates prompts longer than num_ctx, so it must be
    // large enough for the system prompt plus retrieved sources.
    numCtx: readNumber("OLLAMA_NUM_CTX", 8192),

    embeddingQueryPrefix: readOptionalString(
        "EMBEDDING_QUERY_PREFIX",
        usesNomicPrefixes ? "search_query: " : ""
    ),
    embeddingDocumentPrefix: readOptionalString(
        "EMBEDDING_DOCUMENT_PREFIX",
        usesNomicPrefixes ? "search_document: " : ""
    ),

    qdrantUrl: readString("QDRANT_URL", "http://localhost:6333"),

    // Number of chunks sent to the LLM for each question.
    topK: readNumber("RAG_TOP_K", 8),

    // Below this best vector similarity the knowledge base is considered to
    // have nothing relevant, and the LLM is not asked to answer.
    minRelevance: readNumber("RAG_MIN_RELEVANCE", 0.55),

    // When the router calls a message off-topic but retrieval finds a match at
    // least this strong, the message is treated as a project question.
    offTopicOverride: readNumber("RAG_OFFTOPIC_OVERRIDE", 0.7),

    // When the LLM says NOT_FOUND although the best match is at least this
    // strong, it is asked once more without the NOT_FOUND option.
    notFoundRetryScore: readNumber("RAG_NOT_FOUND_RETRY", 0.7),

    // Upper bound on retrieved source text placed in the answer prompt.
    maxContextChars: readNumber("RAG_MAX_CONTEXT_CHARS", 12000),

    // Number of earlier chat messages the router sees.
    historyMessages: readNumber("RAG_HISTORY_MESSAGES", 8),

    projectsFile: readString("PROJECTS_FILE", "projects.json"),
    dataDir: readString("RAG_DATA_DIR", "data")
};
