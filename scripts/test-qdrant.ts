import { getProject, projectIdFromArgs } from "../src/config/projects.js";
import { checkQdrantConnection } from "../src/vector-store/qdrant-client.js";
import { createCollection } from "../src/vector-store/collection-manager.js";

async function main() {

    console.log("\n=================================");
    console.log("        QDRANT CONNECTION TEST");
    console.log("=================================\n");

    const connected = await checkQdrantConnection();

    if (!connected) {
        throw new Error("Unable to connect to Qdrant.");
    }

    console.log("\nCreating collection...\n");

    await createCollection(getProject(projectIdFromArgs()).collection);

    console.log("\n=================================");
    console.log("          TEST COMPLETED");
    console.log("=================================\n");
}

main().catch((error: unknown) => {
    console.error("\nQDRANT TEST FAILED!");

    if (error instanceof Error) {
        console.error(error.message);
    }

    process.exitCode = 1;
});