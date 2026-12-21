import { QdrantClient } from "@qdrant/js-client-rest";

import { settings } from "../config/settings.js";

export const qdrantClient = new QdrantClient({
    url: settings.qdrantUrl
});

export async function checkQdrantConnection(): Promise<boolean> {
    try {
        await qdrantClient.getCollections();

        console.log("Qdrant connected successfully!");

        return true;

    } catch (error) {

        console.error("Qdrant connection failed!");

        if (error instanceof Error) {
            console.error(error.message);
        }

        return false;
    }
}
