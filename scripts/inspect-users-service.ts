import { getProject, projectIdFromArgs } from "../src/config/projects.js";
import { qdrantClient } from "../src/vector-store/qdrant-client.js";

const COLLECTION_NAME = getProject(projectIdFromArgs()).collection;

async function main() {
    const filePath = "apps/api/src/users/users.service.ts";

    console.log(`Inspecting: ${filePath}`);
    console.log("====================================");

    const response = await qdrantClient.scroll(
        COLLECTION_NAME,
        {
            filter: {
                must: [
                    {
                        key: "filePath",
                        match: {
                            value: filePath
                        }
                    }
                ]
            },
            limit: 100,
            with_payload: true,
            with_vector: false
        }
    );

    console.log(`Chunks found: ${response.points.length}`);

    for (const point of response.points) {
        const payload = point.payload as Record<string, unknown>;

        console.log("\n------------------------------------");
        console.log("Chunk:", payload.chunkName);
        console.log("Type:", payload.chunkType);
        console.log("Lines:", `${payload.startLine}-${payload.endLine}`);
        console.log("Content:");
        console.log(payload.content);
    }
}

main().catch(console.error);