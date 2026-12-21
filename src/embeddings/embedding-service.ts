import type { CodeChunk } from "../processing/chunker.js";
import { generateEmbeddings } from "./ollama-embedding.js";

export interface EmbeddedChunk {
    chunk: CodeChunk;
    embedding: number[];
}

export interface EmbeddingServiceResult {
    embeddedChunks: EmbeddedChunk[];
    totalChunks: number;
    totalProcessed: number;
    dimensions: number;
    batchesProcessed: number;
}

const DEFAULT_BATCH_SIZE = 10;

export async function embedChunks(
    chunks: CodeChunk[],
    batchSize: number = DEFAULT_BATCH_SIZE
): Promise<EmbeddingServiceResult> {

    if (chunks.length === 0) {
        throw new Error("No chunks provided for embedding generation.");
    }

    if (!Number.isInteger(batchSize) || batchSize < 1) {
        throw new Error("Batch size must be a positive integer.");
    }

    const embeddedChunks: EmbeddedChunk[] = [];

    let dimensions = 0;
    let batchesProcessed = 0;

    const totalBatches = Math.ceil(chunks.length / batchSize);


    for (let i = 0; i < chunks.length; i += batchSize) {

        const batch = chunks.slice(i, i + batchSize);

        const batchNumber = batchesProcessed + 1;


        // Add useful context to the text being embedded.
        // The original chunk content remains unchanged.
        const texts = batch.map((chunk) => {
            return [
                `Project: ${chunk.projectName}`,
                `File: ${chunk.filePath}`,
                `Name: ${chunk.chunkName}`,
                `Type: ${chunk.chunkType}`,
                "",
                chunk.content
            ].join("\n");
        });

        try {

            const result = await generateEmbeddings(texts, "document");

            if (dimensions === 0) {
                dimensions = result.dimensions;
            }

            if (result.dimensions !== dimensions) {
                throw new Error(
                    `Embedding dimension mismatch. Expected ${dimensions}, received ${result.dimensions}.`
                );
            }

            for (let j = 0; j < batch.length; j++) {

                embeddedChunks.push({
                    chunk: batch[j],
                    embedding: result.embeddings[j]
                });

            }

            batchesProcessed++;

            process.stdout.write(
                `\r    batch ${batchNumber}/${totalBatches} (${embeddedChunks.length}/${chunks.length} chunks)`
            );

        } catch (error) {

            console.error(`\nFailed processing batch ${batchNumber}.`);

            if (error instanceof Error) {
                console.error(error.message);
            }

            throw error;
        }
    }

    process.stdout.write("\n");

    return {
        embeddedChunks,
        totalChunks: chunks.length,
        totalProcessed: embeddedChunks.length,
        dimensions,
        batchesProcessed
    };
}