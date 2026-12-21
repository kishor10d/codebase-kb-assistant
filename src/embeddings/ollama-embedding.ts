import { settings } from "../config/settings.js";
import { debug } from "../utils/logger.js";

export interface EmbeddingResult {
    model: string;
    embeddings: number[][];
    totalProcessed: number;
    dimensions: number;
}

/**
 * "query" for user questions, "document" for indexed chunks. Models such as
 * nomic-embed-text need different prefixes for each to retrieve well.
 */
export type EmbeddingPurpose = "query" | "document";

function applyPrefix(text: string, purpose: EmbeddingPurpose): string {
    const prefix = purpose === "query"
        ? settings.embeddingQueryPrefix
        : settings.embeddingDocumentPrefix;

    return prefix ? `${prefix}${text}` : text;
}

/**
 * Generates embeddings for a collection of text inputs.
 */
export async function generateEmbeddings(
    texts: string[],
    purpose: EmbeddingPurpose = "document"
): Promise<EmbeddingResult> {

    if (texts.length === 0) {
        throw new Error("No text provided for embedding generation.");
    }

    const endpoint = `${settings.ollamaBaseUrl}/api/embed`;

    debug(`Embedding ${texts.length} ${purpose} input(s) with ${settings.embeddingModel}`);

    let response: Response;

    try {
        response = await fetch(endpoint, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                model: settings.embeddingModel,
                input: texts.map((text) => applyPrefix(text, purpose))
            }),
        });
    } catch (error) {
        throw new Error(
            `Cannot reach Ollama at ${settings.ollamaBaseUrl}. Is it running? ` +
                `(${error instanceof Error ? error.message : String(error)})`
        );
    }

    if (!response.ok) {
        const errorText = await response.text();

        throw new Error(
            `Ollama embedding request failed: ${response.status} - ${errorText}`
        );
    }

    const data = await response.json() as {
        model?: string;
        embeddings?: number[][];
    };

    if (!data.embeddings || data.embeddings.length !== texts.length) {
        throw new Error(
            "Embedding count does not match the number of input texts."
        );
    }

    const dimensions = data.embeddings[0]?.length ?? 0;

    if (dimensions === 0) {
        throw new Error("Ollama returned empty embedding vectors.");
    }

    // Ensure all vectors have the same dimensions.
    for (const embedding of data.embeddings) {
        if (embedding.length !== dimensions) {
            throw new Error("Inconsistent embedding dimensions detected.");
        }
    }

    return {
        model: data.model ?? settings.embeddingModel,
        embeddings: data.embeddings,
        totalProcessed: data.embeddings.length,
        dimensions,
    };
}
