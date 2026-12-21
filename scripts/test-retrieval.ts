import { getProject, projectIdFromArgs } from "../src/config/projects.js";
import { retrieveRelevantChunks } from "../src/retrieval/retrieval-service.js";

async function testRetrieval() {

    const project = getProject(projectIdFromArgs());

    const questions = [
        "How can I create a new user account?",
        "Where is the user registration business logic implemented?",
        "How does the application prevent duplicate email addresses?",
        "How are roles assigned when creating a user?",
        "How does the application deactivate a user account?"
    ];

    for (const question of questions) {

        console.log("\n========================================");
        console.log(`QUESTION: ${question}`);
        console.log("========================================");

        try {

            const response = await retrieveRelevantChunks(question, {
                collectionName: project.collection,
                limit: 5
            });

            console.log(`\nResults Found: ${response.totalResults}`);
            console.log(`Top vector score: ${response.topVectorScore.toFixed(4)}`);

            response.results.forEach((result, index) => {

                console.log(`\n--- Result ${index + 1} ---`);

                console.log(`Score: ${result.score.toFixed(4)}`);
                console.log(`File: ${result.filePath}`);
                console.log(`Name: ${result.chunkName}`);
                console.log(`Type: ${result.chunkType}`);
                console.log(`Lines: ${result.startLine}-${result.endLine}`);

                console.log("\nContent:");
                console.log(result.content.substring(0, 500));

                console.log("Final Score:", result.score.toFixed(4));
                console.log("Vector Score:", result.vectorScore.toFixed(4));
                console.log("Keyword Score:", result.keywordScore.toFixed(4));

            });

        } catch (error) {

            console.error("Retrieval failed:", error);

        }
    }
}

testRetrieval().catch(console.error);