import { generateEmbeddings } from "../embeddings/ollama-embedding.js";
import { qdrantClient } from "../vector-store/qdrant-client.js";
import {
    searchChunksByKeyword,
    calculateStructuralBoost
} from "./keyword-search.js";
import { rerankCandidates } from "./reranker.js";
import { debug, isDebug } from "../utils/logger.js";

// Reciprocal Rank Fusion constant
const RRF_K = 60;

export interface RetrievalResult {
    score: number;
    fusionScore: number;
    intentBoost: number;

    vectorScore: number;
    keywordScore: number;
    bm25Score: number;
    structuralBoost: number;

    chunkId: string;
    projectName: string;
    fileName: string;
    filePath: string;
    category: string;
    chunkType: string;
    chunkName: string;
    content: string;
    startLine: number;
    endLine: number;
    rerankBoost: number;
}

export interface RetrievalResponse {
    question: string;
    totalResults: number;
    results: RetrievalResult[];
    // Best cosine similarity from vector search. Used to decide whether the
    // knowledge base contains anything relevant at all.
    topVectorScore: number;
    // Highest exact-identifier boost (a class/method/variable named in the
    // question was found in the code).
    topStructuralBoost: number;
}

export interface RetrievalOptions {
    collectionName: string;
    limit?: number;
}

interface Candidate {
    chunkId: string;
    payload: Record<string, unknown>;

    vectorScore: number;
    bm25Score: number;
    structuralBoost: number;

    fusionScore: number;
    intentBoost: number;
}

function getString(
    payload: Record<string, unknown>,
    key: string
): string {
    const value = payload[key];

    return typeof value === "string" ? value : "";
}

function getNumber(
    payload: Record<string, unknown>,
    key: string
): number {
    const value = payload[key];

    return typeof value === "number" ? value : 0;
}

// --------------------------------------------------
// Query Intent Detection
// --------------------------------------------------

function detectQueryIntent(question: string): {
    implementationIntent: boolean;
    codeLocationIntent: boolean;
} {
    const normalized = question.toLowerCase();

    const codeLocationIntent =
        /\b(where|which file|which method|which function|source code|implemented|implementation|business logic)\b/i
            .test(normalized);

    const implementationIntent =
        codeLocationIntent ||
        /\b(how does|how are|how is|prevent|validate|assign|authenticate|deactivate|handle|process|internally)\b/i
            .test(normalized);

    return {
        implementationIntent,
        codeLocationIntent
    };
}

// --------------------------------------------------
// Intent-aware Ranking Boost
// --------------------------------------------------

function calculateIntentBoost(
    question: string,
    payload: Record<string, unknown>
): number {
    const intent = detectQueryIntent(question);

    if (!intent.implementationIntent) {
        return 0;
    }

    const extension = String(
        payload.extension ?? ""
    ).toLowerCase();

    const chunkType = String(
        payload.chunkType ?? ""
    ).toLowerCase();

    const category = String(
        payload.category ?? ""
    ).toLowerCase();

    const isSourceCode = [
        ".ts",
        ".tsx",
        ".js",
        ".jsx"
    ].includes(extension);

    const isImplementationChunk = [
        "method",
        "function",
        "class"
    ].includes(chunkType);

    let boost = 0;

    // Prefer actual source code for implementation questions.
    if (isSourceCode) {
        boost += 0.002;
    }

    // Methods and functions are usually more useful
    // than generic chunks.
    if (isImplementationChunk) {
        boost += 0.003;
    }

    // Give a small additional preference to backend code.
    if (category === "backend") {
        boost += 0.002;
    }

    // Stronger preference when the user explicitly asks
    // where something is implemented.
    if (intent.codeLocationIntent && isSourceCode) {
        boost += 0.002;
    }

    return boost;
}

// --------------------------------------------------
// Main Hybrid Retrieval Function
// --------------------------------------------------

export async function retrieveRelevantChunks(
    question: string,
    options: RetrievalOptions
): Promise<RetrievalResponse> {

    const { collectionName, limit = 5 } = options;

    const normalizedQuestion = question.trim();

    if (!normalizedQuestion) {
        throw new Error("Search question cannot be empty.");
    }

    if (!Number.isInteger(limit) || limit < 1) {
        throw new Error("Search limit must be a positive integer.");
    }

    debug(`Hybrid retrieval in ${collectionName}: ${normalizedQuestion}`);

    // --------------------------------------------------
    // 1. Generate question embedding
    // --------------------------------------------------

    const embeddingResponse =
        await generateEmbeddings([normalizedQuestion], "query");

    const questionVector =
        embeddingResponse.embeddings[0];

    if (!questionVector || questionVector.length === 0) {
        throw new Error(
            "Failed to generate question embedding."
        );
    }

    // --------------------------------------------------
    // 2. Run vector search and BM25 search in parallel
    // --------------------------------------------------

    // BM25 scores every chunk anyway, so a wide pool is cheap and keeps
    // chunks that rank well in only one of the two searches.
    const candidateLimit = Math.max(limit * 10, 100);

    const [vectorResponse, keywordResults] =
        await Promise.all([

            qdrantClient.query(collectionName, {
                query: questionVector,
                limit: candidateLimit,
                with_payload: true
            }),

            searchChunksByKeyword(
                normalizedQuestion,
                candidateLimit,
                collectionName
            )

        ]);

    const vectorPoints = vectorResponse.points;

    debug(
        `Vector candidates: ${vectorPoints.length}, BM25 candidates: ${keywordResults.length}`
    );

    // --------------------------------------------------
    // 3. Merge candidates using chunkId
    // --------------------------------------------------

    const candidateMap = new Map<string, Candidate>();

    // --------------------------------------------------
    // 4. Process vector search results
    // --------------------------------------------------

    for (
        let index = 0;
        index < vectorPoints.length;
        index++
    ) {

        const point = vectorPoints[index];

        if (!point.payload) {
            continue;
        }

        const payload =
            point.payload as Record<string, unknown>;

        const chunkId = getString(
            payload,
            "chunkId"
        );

        if (!chunkId) {
            continue;
        }

        const vectorScore = Number(
            point.score ?? 0
        );

        const candidate: Candidate = {
            chunkId,
            payload,

            vectorScore,
            bm25Score: 0,

            structuralBoost: calculateStructuralBoost(
                normalizedQuestion,
                payload
            ),

            fusionScore: 0,

            intentBoost: calculateIntentBoost(
                normalizedQuestion,
                payload
            )
        };

        // RRF contribution based on vector ranking.
        candidate.fusionScore +=
            1 / (RRF_K + index + 1);

        candidateMap.set(chunkId, candidate);
    }

    // --------------------------------------------------
    // 5. Process BM25 keyword search results
    // --------------------------------------------------

    for (
        let index = 0;
        index < keywordResults.length;
        index++
    ) {

        const keywordResult = keywordResults[index];

        const chunkId = keywordResult.chunkId;

        if (!chunkId) {
            continue;
        }

        let candidate = candidateMap.get(chunkId);

        if (!candidate) {

            // Candidate was not found in vector search.
            candidate = {
                chunkId,

                payload: keywordResult.payload,

                vectorScore: 0,
                bm25Score: 0,
                structuralBoost: 0,

                fusionScore: 0,

                intentBoost: calculateIntentBoost(
                    normalizedQuestion,
                    keywordResult.payload
                )
            };

            candidateMap.set(chunkId, candidate);
        }

        // Keep BM25 and structural scores for diagnostics.
        candidate.bm25Score =
            keywordResult.bm25Score;

        candidate.structuralBoost =
            keywordResult.structuralBoost;

        // RRF contribution based on keyword ranking.
        candidate.fusionScore +=
            1 / (RRF_K + index + 1);
    }

    // --------------------------------------------------
    // 6. Rerank merged candidates
    // --------------------------------------------------

    const mergedCandidates =
        Array.from(candidateMap.values());

    debug(`Merged candidates: ${mergedCandidates.length}`);

    const rerankedCandidates = rerankCandidates(
        normalizedQuestion,
        mergedCandidates
    );

    if (isDebug()) {
        rerankedCandidates
            .slice(0, limit)
            .forEach((item, index) => {
                debug(
                    `#${index + 1} ${getString(item.candidate.payload, "chunkName")} ` +
                        `(${getString(item.candidate.payload, "filePath")}) ` +
                        `vector=${item.candidate.vectorScore.toFixed(3)} ` +
                        `rrf=${item.candidate.fusionScore.toFixed(5)} ` +
                        `intent=${item.candidate.intentBoost.toFixed(5)} ` +
                        `rerank=${item.rerankBoost.toFixed(5)} ` +
                        `final=${item.finalScore.toFixed(5)}`
                );
            });
    }

    // --------------------------------------------------
    // 7. Convert reranked candidates into RetrievalResult
    // --------------------------------------------------

    const results: RetrievalResult[] =
        rerankedCandidates
            .slice(0, limit)
            .map(item => {

                const candidate = item.candidate;
                const payload = candidate.payload;

                return {
                    score: item.finalScore,

                    fusionScore:
                        candidate.fusionScore,

                    intentBoost:
                        candidate.intentBoost,

                    rerankBoost:
                        item.rerankBoost,

                    vectorScore:
                        candidate.vectorScore,

                    keywordScore:
                        candidate.bm25Score,

                    bm25Score:
                        candidate.bm25Score,

                    structuralBoost:
                        candidate.structuralBoost,

                    chunkId:
                        candidate.chunkId,

                    projectName:
                        getString(payload, "projectName"),

                    fileName:
                        getString(payload, "fileName"),

                    filePath:
                        getString(payload, "filePath"),

                    category:
                        getString(payload, "category"),

                    chunkType:
                        getString(payload, "chunkType"),

                    chunkName:
                        getString(payload, "chunkName"),

                    content:
                        getString(payload, "content"),

                    startLine:
                        getNumber(payload, "startLine"),

                    endLine:
                        getNumber(payload, "endLine")
                };
            });

    const topVectorScore = vectorPoints.reduce(
        (best, point) => Math.max(best, Number(point.score ?? 0)),
        0
    );

    const topStructuralBoost = keywordResults.reduce(
        (best, result) => Math.max(best, result.structuralBoost),
        0
    );

    debug(
        `Top vector score: ${topVectorScore.toFixed(3)}, top identifier boost: ${topStructuralBoost}`
    );

    return {
        question: normalizedQuestion,
        totalResults: results.length,
        results,
        topVectorScore,
        topStructuralBoost
    };
}
