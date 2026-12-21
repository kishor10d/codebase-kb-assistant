import { getProject, projectIdFromArgs } from "../src/config/projects.js";
import {
    searchChunksByKeyword
} from "../src/retrieval/keyword-search.js";

const questions = [
    "How can I create a new user account?",
    "Where is the user registration business logic implemented?",
    "How does the application prevent duplicate email addresses?",
    "How are roles assigned when creating a user?",
    "How does the application deactivate a user account?",
    "UsersService.create",
    "roleIds",
    "ConflictException"
];

async function main() {

    const project = getProject(projectIdFromArgs());

    for (const question of questions) {

        console.log("\n========================================");
        console.log("QUESTION:", question);
        console.log("========================================");

        const results = await searchChunksByKeyword(
            question,
            5,
            project.collection
        );

        console.log(`Results Found: ${results.length}`);

        for (const [index, result] of results.entries()) {

            const payload = result.payload;

            console.log(`\n--- Result ${index + 1} ---`);

            console.log("Final Score:", result.score.toFixed(4));
            console.log("BM25 Score:", result.bm25Score.toFixed(4));
            console.log("Structural Boost:", result.structuralBoost.toFixed(4));
            console.log("File:", payload.filePath);
            console.log("Name:", payload.chunkName);
            console.log("Type:", payload.chunkType);
            console.log("Lines:",
                `${payload.startLine}-${payload.endLine}`
            );

            console.log("\nContent:");
            console.log(payload.content);
        }
    }
}

main().catch(console.error);