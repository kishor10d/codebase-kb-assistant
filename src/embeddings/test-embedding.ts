import { generateEmbeddings } from "./ollama-embedding.js";

async function main() {

    console.log("\n=================================");
    console.log("       OLLAMA EMBEDDING TEST");
    console.log("=================================\n");

    const sampleTexts = [
        "This function authenticates a user using email and password.",
        "This function retrieves all registered users from the database.",
        "This method generates a JWT access token.",
    ];

    const result = await generateEmbeddings(sampleTexts);

    console.log("\nEmbedding Generation Completed!\n");

    console.log("Model:", result.model);
    console.log("Total Processed:", result.totalProcessed);
    console.log("Vector Dimensions:", result.dimensions);

    console.log("\nFirst Embedding Preview:");

    console.log(
        result.embeddings[0].slice(0, 10)
    );

    console.log("\n=================================");
    console.log("       TEST COMPLETED");
    console.log("=================================\n");
}

main().catch((error: unknown) => {
    console.error("\nEMBEDDING TEST FAILED!");

    if (error instanceof Error) {
        console.error(error.message);
    } else {
        console.error(error);
    }

    process.exitCode = 1;
});