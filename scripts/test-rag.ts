import { getProject, projectIdFromArgs } from "../src/config/projects.js";
import { loadProjectProfile } from "../src/config/project-profile.js";
import {
    generateGroundedAnswer,
    hasRelevantContext,
    retrieveForProject
} from "../src/rag/rag-service.js";

/**
 * Raw RAG check without the router: retrieval + grounded answer.
 *   pnpm exec tsx scripts/test-rag.ts [--project <id>]
 */
async function testRAG() {

    const project = getProject(projectIdFromArgs());
    const profile = loadProjectProfile(project);

    if (!profile) {
        throw new Error(`Project ${project.id} is not indexed. Run: pnpm ingest --project ${project.id}`);
    }

    const questions = [
        "How does JWT token validation work in this project?",
        "Where is the database connection configured?",
        "How are user permissions checked?"
    ];

    for (const question of questions) {

        console.log("\n==========================================");
        console.log("QUESTION:", question);
        console.log("==========================================");

        const retrieval = await retrieveForProject(question, project);

        console.log(`Top vector score: ${retrieval.topVectorScore.toFixed(3)}`);

        if (!hasRelevantContext(retrieval)) {
            console.log("No relevant context; the assistant would not answer.");
            continue;
        }

        const result = await generateGroundedAnswer(question, retrieval, profile);

        console.log(`\nSTATUS: ${result.status}\n`);
        console.log(result.text);

        console.log("\nSOURCES:");

        result.sources.forEach((source) => {
            const cited = result.citedSources.includes(source) ? "*" : " ";
            console.log(`${cited} [${source.index}] ${source.filePath}:${source.startLine}-${source.endLine}  ${source.chunkName}`);
        });

        console.log("\nMODEL:", result.model);
    }
}

testRAG().catch(console.error);
