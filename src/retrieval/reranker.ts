export interface RerankCandidate {
    chunkId: string;
    payload: Record<string, unknown>;
    fusionScore: number;
    intentBoost: number;
}

export interface RerankResult<T extends RerankCandidate> {
    candidate: T;
    rerankBoost: number;
    finalScore: number;
}

const STOP_WORDS = new Set([
    "the",
    "a",
    "an",
    "is",
    "are",
    "was",
    "were",
    "how",
    "what",
    "where",
    "when",
    "which",
    "does",
    "do",
    "did",
    "can",
    "could",
    "should",
    "would",
    "will",
    "has",
    "have",
    "had",
    "this",
    "that",
    "these",
    "those",
    "and",
    "or",
    "for",
    "from",
    "with",
    "into",
    "about",
    "application",
    "implemented",
    "implementation"
]);

// --------------------------------------------------
// Token normalization
// --------------------------------------------------

function normalizeToken(token: string): string {
    let value = token.toLowerCase();

    if (value.length > 5 && value.endsWith("ies")) {
        value = value.slice(0, -3) + "y";
    } else if (
        value.length > 5 &&
        value.endsWith("es")
    ) {
        value = value.slice(0, -2);
    } else if (
        value.length > 4 &&
        value.endsWith("s")
    ) {
        value = value.slice(0, -1);
    }

    return value;
}

function tokenize(text: string): string[] {
    const tokens = text
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
        .replace(/[^a-zA-Z0-9]+/g, " ")
        .toLowerCase()
        .split(/\s+/)
        .map(normalizeToken)
        .filter(token =>
            token.length > 2 &&
            !STOP_WORDS.has(token)
        );

    return [...new Set(tokens)];
}

function getPayloadString(
    payload: Record<string, unknown>,
    key: string
): string {
    const value = payload[key];

    return typeof value === "string" ? value : "";
}

// --------------------------------------------------
// Query intent
// --------------------------------------------------

function isBusinessLogicQuestion(question: string): boolean {
    return /\b(business logic|where.*implemented|implementation|internally)\b/i
        .test(question);
}

// --------------------------------------------------
// Calculate lexical relevance
// --------------------------------------------------

function calculateLexicalRelevance(
    queryTokens: string[],
    candidate: RerankCandidate
): number {

    const payload = candidate.payload;

    const chunkName = getPayloadString(
        payload,
        "chunkName"
    );

    const filePath = getPayloadString(
        payload,
        "filePath"
    );

    const fileName = getPayloadString(
        payload,
        "fileName"
    );

    const content = getPayloadString(
        payload,
        "content"
    );

    const nameTokens = new Set(
        tokenize(chunkName)
    );

    const pathTokens = new Set(
        tokenize(`${filePath} ${fileName}`)
    );

    const contentTokens = new Set(
        tokenize(content)
    );

    let matchedWeight = 0;
    let totalWeight = 0;

    for (const token of queryTokens) {

        const nameWeight = 4;
        const pathWeight = 3;
        const contentWeight = 1;

        totalWeight +=
            nameWeight + pathWeight + contentWeight;

        if (nameTokens.has(token)) {
            matchedWeight += nameWeight;
        }

        if (pathTokens.has(token)) {
            matchedWeight += pathWeight;
        }

        if (contentTokens.has(token)) {
            matchedWeight += contentWeight;
        }
    }

    if (totalWeight === 0) {
        return 0;
    }

    return matchedWeight / totalWeight;
}

// --------------------------------------------------
// Structural relevance
// --------------------------------------------------

function calculateLayerBoost(
    question: string,
    candidate: RerankCandidate
): number {

    const payload = candidate.payload;

    const filePath = getPayloadString(
        payload,
        "filePath"
    ).toLowerCase();

    const chunkType = getPayloadString(
        payload,
        "chunkType"
    ).toLowerCase();

    const businessLogicQuestion =
        isBusinessLogicQuestion(question);

    let boost = 0;

    // Prefer implementation chunks for business logic questions.
    if (businessLogicQuestion) {

        if (
            filePath.includes("service") &&
            !filePath.includes("node_modules")
        ) {
            boost += 0.004;
        }

        if (
            chunkType === "method" ||
            chunkType === "function"
        ) {
            boost += 0.002;
        }
    }

    return boost;
}

// --------------------------------------------------
// File-name relevance
// --------------------------------------------------

/**
 * A file named after the topic is usually the definitive place for it:
 * "permissions" -> permissions.ts, "users" -> users.service.ts. The boost
 * scales with how much of the file's base name the question covers, so
 * permissions.ts (fully covered) outranks users.service.ts (half covered).
 */
function calculateFileNameBoost(
    queryTokens: string[],
    candidate: RerankCandidate
): number {

    const fileName = getPayloadString(candidate.payload, "fileName");
    const baseName = fileName.replace(/\.[^.]+$/, "");
    const nameTokens = tokenize(baseName).filter(token => token !== "index");

    if (nameTokens.length === 0) {
        return 0;
    }

    const query = new Set(queryTokens);
    const matched = nameTokens.filter(token => query.has(token)).length;

    return (matched / nameTokens.length) * 0.006;
}

// --------------------------------------------------
// Candidate Reranking
// --------------------------------------------------

export function rerankCandidates<T extends RerankCandidate>(
    question: string,
    candidates: T[]
): RerankResult<T>[] {

    const queryTokens = tokenize(question);

    const results = candidates.map(candidate => {

        const lexicalRelevance =
            calculateLexicalRelevance(
                queryTokens,
                candidate
            );

        const layerBoost =
            calculateLayerBoost(
                question,
                candidate
            );

        // Lexical relevance contributes up to 0.008.
        const lexicalBoost =
            lexicalRelevance * 0.008;

        const fileNameBoost =
            calculateFileNameBoost(queryTokens, candidate);

        const rerankBoost =
            lexicalBoost + layerBoost + fileNameBoost;

        const finalScore =
            candidate.fusionScore +
            candidate.intentBoost +
            rerankBoost;

        return {
            candidate,
            rerankBoost,
            finalScore
        };
    });

    results.sort(
        (a, b) => b.finalScore - a.finalScore
    );

    return results;
}