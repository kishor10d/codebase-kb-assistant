import { getProject, projectIdFromArgs } from "../src/config/projects.js";
import { qdrantClient } from "../src/vector-store/qdrant-client.js";

/**
 * Shows the indexed chunks of one or more files.
 *   pnpm exec tsx scripts/inspect-indexed-file.ts [--project <id>] <relative/path.ts> ...
 */
const COLLECTION_NAME = getProject(projectIdFromArgs()).collection;

async function inspectFile(filePath: string) {

    console.log(`\nInspecting: ${filePath}`);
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

async function main() {

    const args = process.argv.slice(2);
    const filePaths = args.filter((arg, index) =>
        !arg.startsWith("-") && args[index - 1] !== "--project" && args[index - 1] !== "-p"
    );

    if (filePaths.length === 0) {
        filePaths.push("apps/web/src/lib/api-client.ts", "apps/api/src/users/users.controller.ts");
    }

    for (const filePath of filePaths) {
        // Index paths always use forward slashes.
        await inspectFile(filePath.replace(/\\/g, "/"));
    }
}

main().catch(console.error);