import { qdrantClient } from "./qdrant-client.js";

const DEFAULT_VECTOR_SIZE = 768;

export async function collectionExists(collectionName: string): Promise<boolean> {
    const result = await qdrantClient.collectionExists(collectionName);

    return result.exists;
}

export async function createCollection(
    collectionName: string,
    vectorSize: number = DEFAULT_VECTOR_SIZE
): Promise<void> {

    if (await collectionExists(collectionName)) {
        console.log(`Collection already exists: ${collectionName}`);
        return;
    }

    await qdrantClient.createCollection(collectionName, {
        vectors: {
            size: vectorSize,
            distance: "Cosine"
        }
    });

    console.log(`Collection created: ${collectionName} (${vectorSize} dimensions)`);
}

/**
 * Drops and recreates a collection so a re-index never keeps chunks of files
 * that were deleted or renamed in the repository.
 */
export async function resetCollection(
    collectionName: string,
    vectorSize: number
): Promise<void> {

    if (await collectionExists(collectionName)) {
        await qdrantClient.deleteCollection(collectionName);
        console.log(`Collection removed: ${collectionName}`);
    }

    await createCollection(collectionName, vectorSize);
}
