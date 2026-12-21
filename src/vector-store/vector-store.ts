import { createHash } from "node:crypto";

import { qdrantClient } from "./qdrant-client.js";
import type { EmbeddedChunk } from "../embeddings/embedding-service.js";

const UPSERT_BATCH_SIZE = 50;

export interface VectorStoreResult {
    totalChunks: number;
    totalStored: number;
    batchesProcessed: number;
}

// Generate a deterministic UUID from the chunk ID.
function generatePointId(chunkId: string): string {

    const hash = createHash("sha256")
        .update(chunkId)
        .digest("hex");

    const hex = hash.slice(0, 32).split("");

    // Set UUID version 4 and variant bits.
    hex[12] = "4";

    const variant = parseInt(hex[16], 16);
    hex[16] = ((variant & 0x3) | 0x8).toString(16);

    const value = hex.join("");

    return [
        value.slice(0, 8),
        value.slice(8, 12),
        value.slice(12, 16),
        value.slice(16, 20),
        value.slice(20, 32)
    ].join("-");
}

export async function storeChunks(
    embeddedChunks: EmbeddedChunk[],
    collectionName: string,
    projectId: string
): Promise<VectorStoreResult> {

    if (embeddedChunks.length === 0) {
        throw new Error("No embedded chunks provided for storage.");
    }

    const totalBatches = Math.ceil(
        embeddedChunks.length / UPSERT_BATCH_SIZE
    );

    let totalStored = 0;
    let batchesProcessed = 0;


    for (
        let i = 0;
        i < embeddedChunks.length;
        i += UPSERT_BATCH_SIZE
    ) {

        const batch = embeddedChunks.slice(
            i,
            i + UPSERT_BATCH_SIZE
        );

        const batchNumber = batchesProcessed + 1;


        const points = batch.map(({ chunk, embedding }) => {

            return {
                id: generatePointId(chunk.id),

                vector: embedding,

                payload: {
                    chunkId: chunk.id,
                    documentId: chunk.documentId,

                    projectId,

                    projectName: chunk.projectName,

                    fileName: chunk.fileName,
                    filePath: chunk.filePath,
                    extension: chunk.extension,

                    category: chunk.category,
                    chunkType: chunk.chunkType,
                    chunkName: chunk.chunkName,

                    content: chunk.content,

                    startLine: chunk.startLine,
                    endLine: chunk.endLine,

                    tokenEstimate: chunk.tokenEstimate
                }
            };

        });

        await qdrantClient.upsert(
            collectionName,
            {
                wait: true,
                points
            }
        );

        totalStored += batch.length;
        batchesProcessed++;

        process.stdout.write(
            `\r    batch ${batchNumber}/${totalBatches} (${totalStored}/${embeddedChunks.length} stored)`
        );
    }

    process.stdout.write("\n");

    return {
        totalChunks: embeddedChunks.length,
        totalStored,
        batchesProcessed
    };
}