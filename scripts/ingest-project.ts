import fs from "node:fs/promises";
import path from "node:path";

import { settings } from "../src/config/settings.js";
import {
    getProject,
    listProjects,
    projectIdFromArgs,
    type ProjectConfig
} from "../src/config/projects.js";
import {
    deriveAreas,
    extractReadmeDescription,
    saveProjectProfile
} from "../src/config/project-profile.js";
import { scanProject } from "../src/ingestion/scanner.js";
import { loadDocuments } from "../src/ingestion/document-loader.js";
import { chunkDocuments } from "../src/processing/chunker.js";
import { sanitizeChunks } from "../src/processing/secret-filter.js";
import { embedChunks } from "../src/embeddings/embedding-service.js";
import { resetCollection } from "../src/vector-store/collection-manager.js";
import { storeChunks } from "../src/vector-store/vector-store.js";

/**
 * Usage:
 *   pnpm ingest                    index the default project
 *   pnpm ingest --project <id>     index one project from projects.json
 *   pnpm ingest --all              index every project
 *
 * Each run rebuilds the project's collection from scratch, so deleted or
 * renamed files never linger in the knowledge base.
 */

async function readReadme(repoPath: string): Promise<string> {
    for (const name of ["README.md", "readme.md", "Readme.md"]) {
        try {
            return await fs.readFile(path.join(repoPath, name), "utf-8");
        } catch {
            // Try the next name.
        }
    }
    return "";
}

async function ingestProject(project: ProjectConfig): Promise<void> {
    const startedAt = Date.now();

    console.log("\n=================================");
    console.log(` INGESTING: ${project.name} (${project.id})`);
    console.log("=================================");
    console.log(`Repository: ${project.repoPath}`);
    console.log(`Collection: ${project.collection}\n`);

    console.log("1/6 Scanning files...");
    const scanResult = await scanProject(project.repoPath);
    console.log(`    ${scanResult.files.length} eligible files`);

    if (scanResult.files.length === 0) {
        throw new Error(`No eligible files found in ${project.repoPath}.`);
    }

    console.log("2/6 Loading documents...");
    const loadResult = await loadDocuments(scanResult.files, project.name);
    console.log(
        `    loaded ${loadResult.totalLoaded}, skipped ${loadResult.totalSkipped} (empty, binary or >1 MB)`
    );

    console.log("3/6 Chunking...");
    const chunks = chunkDocuments(loadResult.documents);

    const typeCounts: Record<string, number> = {};
    for (const chunk of chunks) {
        typeCounts[chunk.chunkType] = (typeCounts[chunk.chunkType] ?? 0) + 1;
    }
    console.log(`    ${chunks.length} chunks`, typeCounts);

    const chunkedFiles = new Set(chunks.map((chunk) => chunk.filePath));
    const unchunked = loadResult.documents.filter((doc) => !chunkedFiles.has(doc.filePath));
    if (unchunked.length > 0) {
        console.log(`    warning: ${unchunked.length} files produced no chunks:`);
        unchunked.slice(0, 10).forEach((doc) => console.log(`      - ${doc.filePath}`));
    }

    console.log("4/6 Redacting secrets...");
    const sanitization = sanitizeChunks(chunks);
    console.log(
        `    ${sanitization.totalRedactions} redactions in ${sanitization.chunksModified} chunks`
    );

    console.log("5/6 Generating embeddings...");
    const embeddingResult = await embedChunks(sanitization.chunks, 16);

    console.log("6/6 Storing in Qdrant...");
    await resetCollection(project.collection, embeddingResult.dimensions);
    const storage = await storeChunks(
        embeddingResult.embeddedChunks,
        project.collection,
        project.id
    );

    const readme = await readReadme(project.repoPath);

    const profilePath = saveProjectProfile({
        projectId: project.id,
        name: project.name,
        description: project.description || extractReadmeDescription(readme),
        areas: deriveAreas(loadResult.documents.map((doc) => doc.filePath)),
        fileCount: loadResult.totalLoaded,
        chunkCount: storage.totalStored,
        embeddingModel: settings.embeddingModel,
        indexedAt: new Date().toISOString()
    });

    const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);

    console.log("\n---------------------------------");
    console.log(`Done in ${seconds}s: ${storage.totalStored} chunks from ${loadResult.totalLoaded} files.`);
    console.log(`Profile: ${profilePath}`);
    console.log(`Chat with it: pnpm chat --project ${project.id}`);
}

async function main(): Promise<void> {
    const args = process.argv.slice(2);

    const projects = args.includes("--all")
        ? listProjects()
        : [getProject(projectIdFromArgs(args))];

    for (const project of projects) {
        await ingestProject(project);
    }
}

main().catch((error: unknown) => {
    console.error("\nPROJECT INGESTION FAILED!\n");
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
});
